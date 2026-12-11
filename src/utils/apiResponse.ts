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
  if (status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (isHtmlPayload(text, contentType)) {
    return true;
  }
  return false;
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
