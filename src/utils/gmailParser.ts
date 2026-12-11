export interface GmailMessagePart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

export interface GmailHeader {
  name?: string;
  value?: string;
}

export interface GmailMessagePayload {
  headers?: GmailHeader[];
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailMessagePart[];
}

/**
 * Decodes Gmail base64url-encoded UTF-8 strings safely in both browser and Node.
 */
export function decodeBase64Url(data?: string): string {
  if (!data) return '';
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Reads a header value case-insensitively.
 */
export function getHeaderValue(
  headers: GmailHeader[] | undefined,
  headerName: string
): string {
  if (!headers) return '';
  const target = headerName.toLowerCase();
  const match = headers.find((h) => (h.name || '').toLowerCase() === target);
  return match?.value || '';
}

/**
 * Recursively extracts text/plain (preferred) or stripped text/html from a Gmail payload.
 */
export function extractPlainTextFromPayload(
  payload?: GmailMessagePayload
): string {
  if (!payload) return '';

  const findPart = (
    part: GmailMessagePart,
    targetMime: string
  ): string | null => {
    if (part.mimeType === targetMime && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
    if (part.parts) {
      for (const child of part.parts) {
        const found = findPart(child, targetMime);
        if (found !== null) return found;
      }
    }
    return null;
  };

  const plain = findPart(payload, 'text/plain');
  if (plain !== null && plain.trim().length > 0) {
    return plain.trim();
  }

  const html = findPart(payload, 'text/html');
  if (html !== null && html.trim().length > 0) {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }

  return '';
}

/**
 * Extracts raw plain and HTML strings from a Gmail payload so links inside <a href="..."> are preserved.
 */
export function extractRawBodyVariantsFromPayload(payload?: GmailMessagePayload): {
  plain: string;
  html: string;
} {
  if (!payload) return { plain: '', html: '' };

  const findPart = (
    part: GmailMessagePart,
    targetMime: string
  ): string => {
    if (part.mimeType === targetMime && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
    if (part.parts) {
      for (const child of part.parts) {
        const found = findPart(child, targetMime);
        if (found) return found;
      }
    }
    return '';
  };

  return {
    plain: findPart(payload, 'text/plain'),
    html: findPart(payload, 'text/html'),
  };
}
