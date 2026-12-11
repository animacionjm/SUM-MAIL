import {
  BlacklistEntry,
  DailySummaryItem,
  DateSortOrder,
  EmailThread,
  GeminiAnalysisResult,
  ProposedTriageAction,
  TriageFilterBucket,
  WhitelistEntry,
} from '../types/mail';

export const LABEL_NAME = 'IA-Resumidos';
export const MAX_THREADS_PER_RUN = 100;
export const MAX_BODY_LENGTH = 3000;

/**
 * Extracts and normalizes an email address from a Gmail/IMAP "From" header.
 * Example: 'Stripe Billing <facturacion@stripe.com>' -> 'facturacion@stripe.com'
 */
export function extractEmailAddress(fromHeader: string): string {
  const trimmed = (fromHeader || '').trim();
  const bracketMatch = trimmed.match(/<([^>]+)>/);
  const candidate = bracketMatch ? bracketMatch[1] : trimmed;
  return candidate.trim().toLowerCase();
}

/**
 * Extracts domain from a normalized email address.
 */
export function extractDomain(emailOrPattern: string): string {
  const normalized = extractEmailAddress(emailOrPattern);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) return normalized;
  return normalized.slice(atIndex + 1);
}

/**
 * Checks whether a sender matches any rule pattern (exact email, @domain, or domain).
 */
export function matchesSenderPatterns(
  remitente: string,
  entries: Array<{ pattern: string }>
): boolean {
  const email = extractEmailAddress(remitente);
  if (!email || !email.includes('@')) return false;
  const senderDomain = extractDomain(email);

  return entries.some((entry) => {
    const pattern = entry.pattern.trim().toLowerCase();
    if (!pattern) return false;

    if (pattern.startsWith('@')) {
      return senderDomain === pattern.slice(1);
    }
    if (pattern.includes('@')) {
      return email === pattern;
    }
    return senderDomain === pattern;
  });
}

/**
 * Checks whether a sender matches any entry in the whitelist.
 */
export function estaEnListaBlanca(
  remitente: string,
  listaBlanca: WhitelistEntry[]
): boolean {
  return matchesSenderPatterns(remitente, listaBlanca);
}

/**
 * Checks whether a sender matches any entry in the phishing blacklist.
 */
export function estaEnListaNegra(
  remitente: string,
  listaNegra: BlacklistEntry[]
): boolean {
  return matchesSenderPatterns(remitente, listaNegra);
}

/**
 * Validates and normalizes an email or @domain pattern entered by the user.
 */
export function validateSenderPattern(input: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) {
    return {
      valid: false,
      normalized: '',
      error: 'Ingresa un correo completo (ej. avisos@empresa.com) o un dominio (@empresa.com).',
    };
  }

  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      error: 'El patrón no puede contener espacios.',
    };
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const atDomainRegex = /^@[^\s@]+\.[^\s@]{2,}$/;
  const bareDomainRegex = /^[a-z0-9.-]+\.[a-z]{2,}$/;

  if (emailRegex.test(trimmed) || atDomainRegex.test(trimmed)) {
    return { valid: true, normalized: trimmed };
  }

  if (bareDomainRegex.test(trimmed)) {
    return { valid: true, normalized: `@${trimmed}` };
  }

  return {
    valid: false,
    normalized: '',
    error: 'Formato inválido. Usa usuario@dominio.com o @dominio.com.',
  };
}

export const validateWhitelistPattern = validateSenderPattern;

/**
 * Double-checks if a thread already carries the IA-Resumidos label.
 */
export function hasTargetLabel(
  labels: string[],
  targetLabel: string = LABEL_NAME
): boolean {
  const normalizedTarget = targetLabel.trim().toLowerCase();
  return labels.some((lbl) => lbl.trim().toLowerCase() === normalizedTarget);
}

/**
 * Truncates plain email body to 3,000 characters matching Apps Script behavior.
 */
export function truncatePlainBody(
  body: string,
  maxLength: number = MAX_BODY_LENGTH
): string {
  return (body || '').substring(0, maxLength);
}

/**
 * Formats timestamp in es-MX HH:MM format (used for execution log timestamps).
 */
export function formatMexicanTime(date: Date = new Date()): string {
  return date.toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

const SPANISH_SHORT_MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];

/**
 * Formats full date and time consistently in Spanish (e.g. "10 dic 2026, 14:25").
 */
export function formatMexicanDateTime(date: Date = new Date()): string {
  const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const day = String(validDate.getDate()).padStart(2, '0');
  const month = SPANISH_SHORT_MONTHS[validDate.getMonth()] || 'ene';
  const year = validDate.getFullYear();
  const hours = String(validDate.getHours()).padStart(2, '0');
  const minutes = String(validDate.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${year}, ${hours}:${minutes}`;
}

/**
 * Sorts items cleanly by receivedTimestamp (newest or oldest first).
 */
export function sortByReceivedDate<T extends { receivedTimestamp?: number }>(
  items: T[],
  order: DateSortOrder
): T[] {
  return [...items].sort((a, b) => {
    const ta = a.receivedTimestamp ?? 0;
    const tb = b.receivedTimestamp ?? 0;
    return order === 'oldest' ? ta - tb : tb - ta;
  });
}

/**
 * Maps a thread to its post-analysis filter bucket: phishing, spam, relevante, or pendiente.
 */
export function getThreadFilterBucket(thread: EmailThread): TriageFilterBucket {
  if (thread.triageCategory === 'PHISHING' || thread.status === 'trashed') {
    return 'phishing';
  }
  if (thread.triageCategory === 'PROMOCION' || thread.status === 'spam') {
    return 'spam';
  }
  if (
    thread.triageCategory === 'IMPORTANTE' ||
    thread.triageCategory === 'INFORMATIVO' ||
    thread.status === 'labeled' ||
    hasTargetLabel(thread.labels, LABEL_NAME)
  ) {
    return 'relevante';
  }
  return 'pendiente';
}

/**
 * Maps a proposed confirmation action to its filter bucket.
 */
export function getActionFilterBucket(
  action: ProposedTriageAction
): 'phishing' | 'spam' | 'relevante' {
  if (action.action === 'TRASH' || action.categoria === 'PHISHING') {
    return 'phishing';
  }
  if (action.action === 'SPAM' || action.categoria === 'PROMOCION') {
    return 'spam';
  }
  return 'relevante';
}

/**
 * Detects likely phishing false positives where link inspection verified that all
 * reachable URLs point directly to the sender's official domain.
 */
export function shouldAutoUncheckPhishing(action: ProposedTriageAction): boolean {
  if (action.action !== 'TRASH' || action.isBlacklisted) {
    return false;
  }
  const inspections = action.linkInspections;
  if (!inspections || inspections.length === 0) {
    return false;
  }
  const hasHighRiskLink = inspections.some((l) => l.verdict === 'sospechoso');
  if (hasHighRiskLink) {
    return false;
  }
  const reachableLinks = inspections.filter((l) => l.verdict !== 'inacceso');
  if (reachableLinks.length === 0) {
    return false;
  }
  return reachableLinks.every((l) => l.matchesSenderDomain === true);
}

/**
 * Selects up to limit (or all when limit is Infinity) unread inbox threads without IA-Resumidos.
 */
export function selectEligibleThreads(
  threads: EmailThread[],
  labelName: string = LABEL_NAME,
  limit: number = MAX_THREADS_PER_RUN
): EmailThread[] {
  const filtered = threads.filter(
    (t) =>
      t.status === 'pending' &&
      t.isUnread &&
      !hasTargetLabel(t.labels, labelName)
  );
  if (!Number.isFinite(limit) || limit <= 0) {
    return filtered;
  }
  return filtered.slice(0, limit);
}

/**
 * Selects only currently loaded pending threads (ignoring any unfetched remote pages)
 * and computes how many are eligible for AI/rule triage.
 */
export function selectLoadedThreadsForBatch(
  loadedThreads: EmailThread[],
  labelName: string = LABEL_NAME
): {
  pendingThreads: EmailThread[];
  eligibleCount: number;
} {
  const pendingThreads = loadedThreads.filter((t) => t.status === 'pending');
  const eligibleCount = selectEligibleThreads(pendingThreads, labelName, Infinity).length;
  return {
    pendingThreads,
    eligibleCount,
  };
}

/**
 * Computes responsive chunk sizing and concurrency so batch analysis updates progress
 * steadily every few seconds instead of stalling on oversized single requests.
 */
export function getAnalysisBatchConfig(totalExternalThreads: number): {
  chunkSize: number;
  bodyLimit: number;
  concurrency: number;
  wavePauseMs: number;
} {
  if (totalExternalThreads <= 12) {
    return { chunkSize: 6, bodyLimit: 1800, concurrency: 2, wavePauseMs: 0 };
  }
  if (totalExternalThreads <= 50) {
    return { chunkSize: 8, bodyLimit: 1200, concurrency: 2, wavePauseMs: 200 };
  }
  return { chunkSize: 10, bodyLimit: 900, concurrency: 2, wavePauseMs: 300 };
}

/**
 * Maps an analyzed, blacklisted, or whitelisted thread into a proposed action for user confirmation.
 */
export function buildProposedAction(
  thread: EmailThread,
  analysis: GeminiAnalysisResult | null,
  isWhitelisted: boolean,
  labelName: string = LABEL_NAME,
  isBlacklisted: boolean = false
): ProposedTriageAction {
  if (hasTargetLabel(thread.labels, labelName)) {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'SKIP',
      logTag: 'OMITIDO - YA ETIQUETADO',
      razon: `El hilo ya cuenta con la etiqueta ${labelName}.`,
      resumen: '',
      isWhitelisted,
      isBlacklisted: false,
      selected: false,
    };
  }

  if (isBlacklisted) {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'TRASH',
      logTag: 'LISTA NEGRA',
      categoria: 'PHISHING',
      nivelRiesgo: 'alto',
      razon: 'Remitente registrado en lista negra de phishing.',
      resumen: '',
      isWhitelisted: false,
      isBlacklisted: true,
      selected: true,
    };
  }

  if (isWhitelisted) {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'LABEL_AND_SUMMARIZE',
      logTag: 'LISTA BLANCA',
      categoria: 'IMPORTANTE',
      nivelRiesgo: 'bajo',
      razon: 'Remitente incluido en lista blanca de confianza.',
      resumen: `Correo de remitente confiable en lista blanca. Asunto: ${thread.subject}.`,
      isWhitelisted: true,
      isBlacklisted: false,
      selected: true,
    };
  }

  if (!analysis) {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'ERROR',
      logTag: 'ERROR - ANÁLISIS',
      razon: 'No se recibió respuesta de análisis.',
      resumen: '',
      isWhitelisted: false,
      isBlacklisted: false,
      selected: false,
    };
  }

  if (analysis.categoria === 'PHISHING') {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'TRASH',
      logTag: 'ELIMINADO - PHISHING',
      categoria: analysis.categoria,
      nivelRiesgo: analysis.nivelRiesgo,
      razon: analysis.razon,
      resumen: analysis.resumen,
      isWhitelisted: false,
      isBlacklisted: false,
      selected: true,
    };
  }

  if (analysis.categoria === 'PROMOCION') {
    return {
      threadId: thread.threadId,
      from: thread.from,
      subject: thread.subject,
      permalink: thread.permalink,
      receivedAt: thread.receivedAt,
      receivedTimestamp: thread.receivedTimestamp,
      action: 'SPAM',
      logTag: 'SPAM - PROMOCIÓN',
      categoria: analysis.categoria,
      nivelRiesgo: analysis.nivelRiesgo,
      razon: analysis.razon,
      resumen: analysis.resumen,
      isWhitelisted: false,
      isBlacklisted: false,
      selected: true,
    };
  }

  return {
    threadId: thread.threadId,
    from: thread.from,
    subject: thread.subject,
    permalink: thread.permalink,
    receivedAt: thread.receivedAt,
    receivedTimestamp: thread.receivedTimestamp,
    action: 'LABEL_AND_SUMMARIZE',
    logTag: 'GUARDADO PARA RESUMEN',
    categoria: analysis.categoria,
    nivelRiesgo: analysis.nivelRiesgo,
    razon: analysis.razon,
    resumen: analysis.resumen,
    isWhitelisted: false,
    isBlacklisted: false,
    selected: true,
  };
}

/**
 * Registers or updates phishing senders into the blacklist upon confirmation,
 * automatically excluding any senders present in the trusted whitelist.
 */
export function registerPhishingBlacklistEntries(
  current: BlacklistEntry[],
  phishingItems: Array<{ from: string; razon: string }>,
  dateStr: string = new Date().toISOString().slice(0, 10),
  whitelist: WhitelistEntry[] = []
): BlacklistEntry[] {
  let next = [...current];

  for (const item of phishingItems) {
    if (whitelist.length > 0 && estaEnListaBlanca(item.from, whitelist)) {
      continue;
    }

    const email = extractEmailAddress(item.from);
    if (!email || !email.includes('@')) continue;
    const domain = extractDomain(email);

    const existingIndex = next.findIndex((entry) => {
      const p = entry.pattern.trim().toLowerCase();
      return p === email || p === `@${domain}`;
    });

    if (existingIndex !== -1) {
      const existing = next[existingIndex];
      next[existingIndex] = {
        ...existing,
        hits: (existing.hits || 0) + 1,
        reason: item.razon || existing.reason,
      };
    } else {
      next = [
        {
          id: `bl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          pattern: email,
          reason: item.razon || 'Detectado automáticamente como phishing',
          addedAt: dateStr,
          source: 'auto',
          hits: 1,
        },
        ...next,
      ];
    }
  }

  return next;
}

/**
 * Deduplicates unread message stubs by threadId and computes total remaining unread threads to summarize.
 */
export function summarizeUnreadBacklog(
  messages: Array<{ id: string; threadId: string }>,
  nextPageToken?: string,
  resultSizeEstimate?: number,
  maxPerRun: number = MAX_THREADS_PER_RUN
): {
  batchRefs: Array<{ id: string; threadId: string }>;
  remainingRefs: Array<{ id: string; threadId: string }>;
  totalRemaining: number;
  isEstimate: boolean;
} {
  const uniqueAll: Array<{ id: string; threadId: string }> = [];
  const seenThreads = new Set<string>();

  for (const msg of messages) {
    if (!msg.threadId || seenThreads.has(msg.threadId)) continue;
    seenThreads.add(msg.threadId);
    uniqueAll.push(msg);
  }

  const isEstimate = Boolean(nextPageToken);
  const totalRemaining = isEstimate
    ? Math.max(uniqueAll.length, resultSizeEstimate || uniqueAll.length)
    : uniqueAll.length;

  return {
    batchRefs: uniqueAll.slice(0, maxPerRun),
    remainingRefs: uniqueAll.slice(maxPerRun),
    totalRemaining,
    isEstimate,
  };
}

/**
 * Formats daily summary items into a clean Markdown digest for export/copy.
 */
export function formatSummaryMarkdown(summaries: DailySummaryItem[]): string {
  if (summaries.length === 0) {
    return '# Resumen Diario de Correos\n\nNo hay correos resumidos para mostrar.';
  }

  const lines = ['# Resumen Diario de Correos', ''];
  for (const item of summaries) {
    lines.push(`## ${item.asunto}`);
    lines.push(`- **De:** ${item.remitente}`);
    lines.push(`- **Fecha:** ${item.fecha}`);
    if (item.categoria) {
      lines.push(`- **Categoría:** ${item.categoria}`);
    }
    lines.push(`- **Resumen:** ${item.resumen}`);
    if (item.enlace) {
      lines.push(`- **Hilo:** ${item.enlace}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
