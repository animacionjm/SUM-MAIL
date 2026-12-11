import {
  DailySummaryItem,
  EmailThread,
  GeminiAnalysisResult,
  LinkInspectionResult,
} from '../types/mail';
import {
  extractPlainTextFromPayload,
  extractRawBodyVariantsFromPayload,
  getHeaderValue,
  GmailMessagePayload,
} from '../utils/gmailParser';
import { extractInspectableUrls } from '../utils/linkSecurity';
import {
  parseApiJsonOrThrow,
  shouldRetryApiResponse,
} from '../utils/apiResponse';
import {
  computeQuotaCooldownMs,
  formatGmailApiError,
  isGmailQuotaError,
  pause,
} from '../utils/gmailRateLimit';
import {
  clearPersistentThreadCache,
  evictPersistentCachedThread,
  getPersistentCachedThreads,
  savePersistentCachedThreads,
} from '../utils/threadCache';
import {
  formatMexicanDateTime,
  LABEL_NAME,
  MAX_BODY_LENGTH,
  MAX_THREADS_PER_RUN,
  summarizeUnreadBacklog,
} from '../utils/triageEngine';

const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const LABELS_CACHE_TTL_MS = 5 * 60 * 1000;
const LIST_PAGE_SIZE = 500;
const MAX_LIST_PAGES = 20;
const INITIAL_FETCH_CHUNK_SIZE = 6;
const INITIAL_FETCH_CHUNK_DELAY_MS = 280;
const ACTION_CHUNK_SIZE = 5;
const ACTION_CHUNK_DELAY_MS = 200;
const MAX_QUOTA_RETRIES = 4;
const MAX_API_PROXY_RETRIES = 2;

interface GmailLabel {
  id: string;
  name: string;
}

interface CachedLabelsState {
  token: string;
  fetchedAt: number;
  labelId: string | null;
  labelsMap: Map<string, string>;
}

const messageCache = new Map<string, EmailThread>();
let labelsCache: CachedLabelsState | null = null;
let quotaCooldownUntil = 0;
let adaptiveChunkSize = INITIAL_FETCH_CHUNK_SIZE;
let adaptiveFetchDelayMs = INITIAL_FETCH_CHUNK_DELAY_MS;

export function clearGmailCache(): void {
  messageCache.clear();
  labelsCache = null;
  quotaCooldownUntil = 0;
  adaptiveChunkSize = INITIAL_FETCH_CHUNK_SIZE;
  adaptiveFetchDelayMs = INITIAL_FETCH_CHUNK_DELAY_MS;
  void clearPersistentThreadCache();
}

export async function postApiJson<T>(
  url: string,
  body: unknown,
  options?: { timeoutMs?: number; maxRetries?: number }
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? 40000;
  const maxRetries = options?.maxRetries ?? MAX_API_PROXY_RETRIES;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    let text = '';
    try {
      response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
      });
      text = await response.text();
    } catch (err: unknown) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (attempt < maxRetries) {
        await pause(1000 * (attempt + 1));
        continue;
      }
      throw new Error(
        isAbort
          ? 'El análisis tardó demasiado en responder (tiempo agotado). Intenta de nuevo.'
          : err instanceof Error
          ? err.message
          : 'Error de red al comunicarse con el servidor.'
      );
    } finally {
      clearTimeout(timer);
    }

    const contentType = response.headers.get('content-type') || '';

    if (
      attempt < maxRetries &&
      shouldRetryApiResponse(response.status, text, contentType)
    ) {
      await pause(1200 * (attempt + 1));
      continue;
    }

    const data = parseApiJsonOrThrow<T & { error?: string }>(
      response.status,
      text,
      contentType
    );

    if (!response.ok) {
      throw new Error(
        data?.error || `Error del servidor al analizar correos (HTTP ${response.status}).`
      );
    }

    return data;
  }

  throw new Error(
    'No se recibió una respuesta JSON válida del servidor. Recarga la página e intenta de nuevo.'
  );
}

export async function analyzeEmailWithGemini(params: {
  remitente: string;
  asunto: string;
  cuerpo: string;
}): Promise<GeminiAnalysisResult> {
  return postApiJson<GeminiAnalysisResult>('/api/analyze', params, {
    timeoutMs: 30000,
    maxRetries: 1,
  });
}

export async function analyzeEmailBatchWithGemini(
  emails: Array<{
    threadId: string;
    remitente: string;
    asunto: string;
    cuerpo: string;
  }>
): Promise<Array<GeminiAnalysisResult & { threadId: string }>> {
  const data = await postApiJson<{
    results?: Array<GeminiAnalysisResult & { threadId: string }>;
  }>('/api/analyze-batch', { emails }, { timeoutMs: 35000, maxRetries: 1 });

  return data.results || [];
}

export async function generateDailyDigestReport(
  items: DailySummaryItem[]
): Promise<string[]> {
  const data = await postApiJson<{ lines?: string[] }>('/api/daily-digest', {
    items: items.map((i) => ({
      remitente: i.remitente,
      asunto: i.asunto,
      resumen: i.resumen,
      fecha: i.fecha,
      categoria: i.categoria || (i.origen === 'lista_blanca' ? 'IMPORTANTE' : 'INFORMATIVO'),
    })),
  });
  return data.lines || [];
}

export async function inspectEmailLinks(
  urls: string[],
  senderDomain?: string
): Promise<LinkInspectionResult[]> {
  if (urls.length === 0) return [];
  const data = await postApiJson<{ results?: LinkInspectionResult[] }>(
    '/api/inspect-links',
    { urls, senderDomain }
  );
  return data.results || [];
}

async function fetchGmailJson<T>(
  url: string,
  accessToken: string,
  init: RequestInit = {},
  onWait?: (waitMs: number) => void
): Promise<T> {
  for (let attempt = 0; attempt <= MAX_QUOTA_RETRIES; attempt++) {
    const remainingCooldown = quotaCooldownUntil - Date.now();
    if (remainingCooldown > 0) {
      onWait?.(remainingCooldown);
      await pause(remainingCooldown);
    }

    const response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });

    const text = await response.text();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        if (!response.ok) {
          throw new Error(
            `Error de conexión con Gmail (HTTP ${response.status}). Vuelve a iniciar sesión con Google.`
          );
        }
        throw new Error('Gmail devolvió una respuesta inesperada.');
      }
    }

    if (response.ok) {
      return parsed as T;
    }

    const errObj = parsed as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string }>;
      };
    };
    const rawMessage = errObj?.error?.message || '';
    const reason = errObj?.error?.errors?.[0]?.reason || '';

    if (
      attempt < MAX_QUOTA_RETRIES &&
      isGmailQuotaError(response.status, rawMessage, reason)
    ) {
      const waitMs = computeQuotaCooldownMs(
        attempt,
        response.headers.get('Retry-After')
      );
      quotaCooldownUntil = Math.max(quotaCooldownUntil, Date.now() + waitMs);
      adaptiveChunkSize = 4;
      adaptiveFetchDelayMs = Math.min(adaptiveFetchDelayMs + 250, 1200);
      const effectiveWait = Math.max(waitMs, quotaCooldownUntil - Date.now());
      onWait?.(effectiveWait);
      await pause(effectiveWait);
      continue;
    }

    throw new Error(formatGmailApiError(response.status, rawMessage, reason));
  }

  throw new Error(
    'Se alcanzó el límite temporal de consultas por minuto de Gmail API. Espera unos segundos e intenta de nuevo.'
  );
}

async function findOrCreateLabel(
  accessToken: string,
  createIfMissing: boolean
): Promise<{
  labelId: string | null;
  created: boolean;
  labelsMap: Map<string, string>;
}> {
  const now = Date.now();
  if (
    labelsCache &&
    labelsCache.token === accessToken &&
    now - labelsCache.fetchedAt < LABELS_CACHE_TTL_MS &&
    (labelsCache.labelId || !createIfMissing)
  ) {
    return {
      labelId: labelsCache.labelId,
      created: false,
      labelsMap: labelsCache.labelsMap,
    };
  }

  const labelsRes = await fetchGmailJson<{ labels?: GmailLabel[] }>(
    `${GMAIL_BASE}/labels`,
    accessToken
  );

  const labels = labelsRes.labels || [];
  const labelsMap = new Map<string, string>();
  let targetLabelId: string | null = null;

  for (const lbl of labels) {
    labelsMap.set(lbl.id, lbl.name);
    if (lbl.name.toLowerCase() === LABEL_NAME.toLowerCase()) {
      targetLabelId = lbl.id;
    }
  }

  if (!targetLabelId && createIfMissing) {
    const createdLabel = await fetchGmailJson<GmailLabel>(
      `${GMAIL_BASE}/labels`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          name: LABEL_NAME,
          labelListVisibility: 'labelShow',
          messageListVisibility: 'show',
        }),
      }
    );
    targetLabelId = createdLabel.id;
    labelsMap.set(createdLabel.id, createdLabel.name);
    labelsCache = {
      token: accessToken,
      fetchedAt: Date.now(),
      labelId: targetLabelId,
      labelsMap,
    };
    return { labelId: targetLabelId, created: true, labelsMap };
  }

  labelsCache = {
    token: accessToken,
    fetchedAt: Date.now(),
    labelId: targetLabelId,
    labelsMap,
  };
  return { labelId: targetLabelId, created: false, labelsMap };
}

async function fetchThreadsByRefsInternal(
  accessToken: string,
  refs: Array<{ id: string; threadId: string }>,
  labelsMap: Map<string, string>,
  onProgress?: (loaded: number, total: number) => void,
  onStatus?: (message: string) => void
): Promise<{
  threads: EmailThread[];
  remainingUnfetchedRefs: Array<{ id: string; threadId: string }>;
  warningMessage?: string;
}> {
  const total = refs.length;
  const resolvedByThreadId = new Map<string, EmailThread>();
  const missingFromMemory: Array<{ id: string; threadId: string }> = [];

  for (const ref of refs) {
    const cached = messageCache.get(ref.id);
    if (cached) {
      resolvedByThreadId.set(ref.threadId, cached);
    } else {
      missingFromMemory.push(ref);
    }
  }

  let toFetch = missingFromMemory;
  if (missingFromMemory.length > 0) {
    const persisted = await getPersistentCachedThreads(
      missingFromMemory.map((r) => r.id)
    );
    if (persisted.size > 0) {
      const stillMissing: Array<{ id: string; threadId: string }> = [];
      for (const ref of missingFromMemory) {
        const hit = persisted.get(ref.id);
        if (hit && typeof hit.receivedTimestamp === 'number') {
          messageCache.set(ref.id, hit);
          resolvedByThreadId.set(ref.threadId, hit);
        } else {
          stillMissing.push(ref);
        }
      }
      toFetch = stillMissing;
    }
  }

  onProgress?.(resolvedByThreadId.size, total);

  let warningMessage: string | undefined;
  let index = 0;

  while (index < toFetch.length) {
    const chunkSize = Math.max(2, adaptiveChunkSize);
    const chunk = toFetch.slice(index, index + chunkSize);

    try {
      const chunkResults = await Promise.all(
        chunk.map(async (ref) => {
          const msgData = await fetchGmailJson<{
            id: string;
            threadId: string;
            historyId?: string;
            snippet?: string;
            internalDate?: string;
            labelIds?: string[];
            payload?: GmailMessagePayload;
          }>(
            `${GMAIL_BASE}/messages/${ref.id}?format=full`,
            accessToken,
            {},
            (waitMs) => {
              onStatus?.(
                `Límite temporal de Gmail; reanudando en ${Math.ceil(waitMs / 1000)}s (${resolvedByThreadId.size}/${total})...`
              );
            }
          );

          const headers = msgData.payload?.headers;
          const from = getHeaderValue(headers, 'From') || 'Remitente desconocido';
          const subject = getHeaderValue(headers, 'Subject') || '(Sin asunto)';
          const plainBody = extractPlainTextFromPayload(msgData.payload).substring(
            0,
            MAX_BODY_LENGTH
          );
          const { plain: rawPlain, html: rawHtml } = extractRawBodyVariantsFromPayload(
            msgData.payload
          );
          const links = extractInspectableUrls(rawPlain || plainBody, rawHtml, 4);

          const labelIds = msgData.labelIds || [];
          const labelNames = labelIds.map((id) => labelsMap.get(id) || id);
          const receivedDate = msgData.internalDate
            ? new Date(Number(msgData.internalDate))
            : new Date();

          const entry: EmailThread = {
            id: msgData.id,
            threadId: msgData.threadId || ref.threadId,
            provider: 'gmail',
            from,
            subject,
            snippet: msgData.snippet || '',
            plainBody: plainBody || msgData.snippet || '',
            links,
            receivedAt: formatMexicanDateTime(receivedDate),
            receivedTimestamp: receivedDate.getTime(),
            isUnread: labelIds.includes('UNREAD'),
            labels: labelNames,
            permalink: `https://mail.google.com/mail/u/0/#inbox/${msgData.threadId || ref.threadId}`,
            historyId: msgData.historyId,
            status: 'pending' as const,
          };

          return entry;
        })
      );

      for (const item of chunkResults) {
        messageCache.set(item.id, item);
        resolvedByThreadId.set(item.threadId, item);
      }
      void savePersistentCachedThreads(chunkResults);

      index += chunk.length;
      onProgress?.(resolvedByThreadId.size, total);

      if (index < toFetch.length) {
        await pause(adaptiveFetchDelayMs);
      }
    } catch (err: unknown) {
      const e = err as Error;
      if (resolvedByThreadId.size > 0) {
        warningMessage = `${e.message} Se cargaron ${resolvedByThreadId.size} de ${total} hilos (los ya descargados quedan guardados en caché).`;
        break;
      }
      throw err;
    }
  }

  const orderedThreads: EmailThread[] = [];
  const remainingUnfetchedRefs: Array<{ id: string; threadId: string }> = [];
  for (const ref of refs) {
    const t = resolvedByThreadId.get(ref.threadId);
    if (t) {
      orderedThreads.push(t);
    } else {
      remainingUnfetchedRefs.push(ref);
    }
  }

  return { threads: orderedThreads, remainingUnfetchedRefs, warningMessage };
}

export async function fetchGmailThreadsByRefs(
  accessToken: string,
  refs: Array<{ id: string; threadId: string }>,
  onProgress?: (loaded: number, total: number) => void,
  onStatus?: (message: string) => void
): Promise<{
  threads: EmailThread[];
  remainingUnfetchedRefs: Array<{ id: string; threadId: string }>;
  warningMessage?: string;
}> {
  if (refs.length === 0) {
    return { threads: [], remainingUnfetchedRefs: [] };
  }
  const { labelsMap } = await findOrCreateLabel(accessToken, false);
  return fetchThreadsByRefsInternal(
    accessToken,
    refs,
    labelsMap,
    onProgress,
    onStatus
  );
}

export async function fetchGmailUnreadThreads(
  accessToken: string,
  onProgress?: (loaded: number, total: number) => void,
  onStatus?: (message: string) => void
): Promise<{
  labelId: string | null;
  labelExists: boolean;
  threads: EmailThread[];
  pendingRefs: Array<{ id: string; threadId: string }>;
  totalRemainingCount: number;
  isRemainingEstimate: boolean;
  warningMessage?: string;
}> {
  const query = `is:unread in:inbox -label:${LABEL_NAME}`;

  const buildListUrl = (pageToken?: string) => {
    const params = new URLSearchParams({
      q: query,
      maxResults: String(LIST_PAGE_SIZE),
      fields: 'messages(id,threadId),nextPageToken,resultSizeEstimate',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }
    return `${GMAIL_BASE}/messages?${params.toString()}`;
  };

  type MessagesListResponse = {
    messages?: Array<{ id: string; threadId: string }>;
    nextPageToken?: string;
    resultSizeEstimate?: number;
  };

  const [{ labelId, labelsMap }, firstPage] = await Promise.all([
    findOrCreateLabel(accessToken, false),
    fetchGmailJson<MessagesListResponse>(buildListUrl(), accessToken),
  ]);

  const allMessages: Array<{ id: string; threadId: string }> = [
    ...(firstPage.messages || []),
  ];
  let nextPageToken = firstPage.nextPageToken;
  let lastResultSizeEstimate = firstPage.resultSizeEstimate;
  let pageCount = 1;

  while (nextPageToken && pageCount < MAX_LIST_PAGES) {
    const nextPage = await fetchGmailJson<MessagesListResponse>(
      buildListUrl(nextPageToken),
      accessToken
    );
    if (nextPage.messages?.length) {
      allMessages.push(...nextPage.messages);
    }
    nextPageToken = nextPage.nextPageToken;
    if (typeof nextPage.resultSizeEstimate === 'number') {
      lastResultSizeEstimate = nextPage.resultSizeEstimate;
    }
    pageCount += 1;
  }

  const {
    batchRefs: uniqueRefs,
    remainingRefs,
    totalRemaining,
    isEstimate,
  } = summarizeUnreadBacklog(
    allMessages,
    nextPageToken,
    lastResultSizeEstimate,
    MAX_THREADS_PER_RUN
  );

  const {
    threads: orderedThreads,
    remainingUnfetchedRefs,
    warningMessage,
  } = await fetchThreadsByRefsInternal(
    accessToken,
    uniqueRefs,
    labelsMap,
    onProgress,
    onStatus
  );

  return {
    labelId,
    labelExists: Boolean(labelId),
    threads: orderedThreads,
    pendingRefs: [...remainingUnfetchedRefs, ...remainingRefs],
    totalRemainingCount: totalRemaining,
    isRemainingEstimate: isEstimate,
    warningMessage,
  };
}

function evictThreadFromCache(threadId: string): void {
  for (const [msgId, entry] of messageCache.entries()) {
    if (entry.threadId === threadId) {
      messageCache.delete(msgId);
    }
  }
  void evictPersistentCachedThread(threadId);
}

export async function executeGmailActions(
  accessToken: string,
  actions: Array<{ threadId: string; action: 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM' }>,
  onProgress?: (processed: number, total: number) => void
): Promise<{
  labelId: string | null;
  labelCreated: boolean;
  results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
}> {
  const needsLabel = actions.some((a) => a.action === 'LABEL_AND_SUMMARIZE');
  let labelId: string | null = null;
  let labelCreated = false;

  if (needsLabel) {
    const ensured = await findOrCreateLabel(accessToken, true);
    labelId = ensured.labelId;
    labelCreated = ensured.created;
  }

  const results: Array<{
    threadId: string;
    action: string;
    ok: boolean;
    error?: string;
  }> = [];

  onProgress?.(0, actions.length);

  for (let i = 0; i < actions.length; i += ACTION_CHUNK_SIZE) {
    const chunk = actions.slice(i, i + ACTION_CHUNK_SIZE);
    const chunkResults = await Promise.all(
      chunk.map(async (item) => {
        try {
          if (item.action === 'TRASH') {
            await fetchGmailJson(`${GMAIL_BASE}/threads/${item.threadId}/trash`, accessToken, {
              method: 'POST',
            });
            evictThreadFromCache(item.threadId);
          } else if (item.action === 'SPAM') {
            await fetchGmailJson(`${GMAIL_BASE}/threads/${item.threadId}/modify`, accessToken, {
              method: 'POST',
              body: JSON.stringify({
                addLabelIds: ['SPAM'],
                removeLabelIds: ['INBOX'],
              }),
            });
            evictThreadFromCache(item.threadId);
          } else if (item.action === 'LABEL_AND_SUMMARIZE' && labelId) {
            await fetchGmailJson(`${GMAIL_BASE}/threads/${item.threadId}/modify`, accessToken, {
              method: 'POST',
              body: JSON.stringify({
                addLabelIds: [labelId],
                removeLabelIds: ['UNREAD'],
              }),
            });
            evictThreadFromCache(item.threadId);
          }
          return { threadId: item.threadId, action: item.action, ok: true };
        } catch (err: unknown) {
          const e = err as Error;
          return {
            threadId: item.threadId,
            action: item.action,
            ok: false,
            error: e.message,
          };
        }
      })
    );

    results.push(...chunkResults);
    onProgress?.(results.length, actions.length);

    if (i + ACTION_CHUNK_SIZE < actions.length) {
      await pause(ACTION_CHUNK_DELAY_MS);
    }
  }

  return {
    labelId,
    labelCreated,
    results,
  };
}
