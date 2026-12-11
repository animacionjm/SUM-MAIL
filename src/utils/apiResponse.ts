export function isHtmlPayload(text: string, contentType: string = ''): boolean {
  const ct = contentType.trim().toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml+xml')) {
    return true;
  }
  const trimmed = (text || '').trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<?xml')
  );
}

export function shouldRetryApiResponse(
  status: number,
  text: string,
  contentType: string = ''
): boolean {
  if (isHtmlPayload(text, contentType)) {
    return true;
  }
  const ct = contentType.trim().toLowerCase();
  const isJsonError = ct.includes('application/json') && (text || '').trimStart().startsWith('{');
  if (isJsonError) {
    return false;
  }
  if (status === 502 || status === 503 || status === 504) {
    return true;
  }
  return false;
}

export function isTransientModelError(error: unknown): boolean {
  const err = (error || {}) as { status?: number; message?: string };
  const status = Number(err.status || 0);
  if ([408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  const msg = String(err.message || '').toUpperCase();
  return (
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('HIGH DEMAND') ||
    msg.includes('OVERLOADED') ||
    msg.includes('TRY AGAIN LATER') ||
    msg.includes('TIMEOUT') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('ECONNRESET') ||
    msg.includes('"CODE":429') ||
    msg.includes('"CODE":503')
  );
}

export function computeModelCooldownMs(error: unknown): number {
  const err = (error || {}) as { status?: number; message?: string };
  const msg = String(err.message || '');
  const upper = msg.toUpperCase();

  const retryMatch = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryMatch) {
    const seconds = Number(retryMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.max(seconds * 1000, 60_000), 24 * 60 * 60 * 1000);
    }
  }

  if (
    Number(err.status) === 429 ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('PERDAY') ||
    upper.includes('PER_DAY')
  ) {
    return 60 * 60 * 1000;
  }

  return 2 * 60 * 1000;
}

export function stripMarkdownCodeFence(rawText: string): string {
  const trimmed = (rawText || '').trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export function parseApiJsonOrThrow<T>(
  status: number,
  text: string,
  contentType: string = ''
): T {
  if (!text) {
    return {} as T;
  }

  if (isHtmlPayload(text, contentType)) {
    throw new Error(
      `El servidor de vista previa devolvió HTML en lugar de JSON (HTTP ${status}). Recarga la página completa para renovar la sesión de la aplicación.`
    );
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `El servidor devolvió una respuesta no válida (HTTP ${status}). Recarga la página e intenta de nuevo.`
    );
  }
}
