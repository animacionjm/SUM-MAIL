import {
  BlacklistEntry,
  DailySummaryItem,
  EmailThread,
  GeminiAnalysisResult,
  ProposedTriageAction,
  WhitelistEntry,
} from '../types/mail';

export const LABEL_NAME = 'IA-Resumidos';
export const MAX_THREADS_PER_RUN = 100;
export const MAX_BODY_LENGTH = 3000;

/**
 * Extracts and normalizes an email address from a Gmail "From" header.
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
 * Formats timestamp in es-MX HH:MM format matching Apps Script.
 */
export function formatMexicanTime(date: Date = new Date()): string {
  return date.toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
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
 * Registers or updates phishing senders into the blacklist upon confirmation.
 */
export function registerPhishingBlacklistEntries(
  current: BlacklistEntry[],
  phishingItems: Array<{ from: string; razon: string }>,
  dateStr: string = new Date().toISOString().slice(0, 10)
): BlacklistEntry[] {
  let next = [...current];

  for (const item of phishingItems) {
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
    lines.push(`- **Hora:** ${item.fecha}`);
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
