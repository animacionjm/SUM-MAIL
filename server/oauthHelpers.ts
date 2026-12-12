import crypto from 'node:crypto';
import type { CookieOptions } from 'express';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
export const BROWSER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days sliding TTL
const MAX_BROWSER_SESSIONS = 1000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'sum_mail_session';

export interface PendingOAuthState {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

export interface StoredImapAccount {
  id: string;
  sessionId: string;
  email: string;
  username: string;
  password: string;
  host: string;
  port: number;
  secure: boolean;
  label: string;
  connectedAt: string;
}

export interface StoredMicrosoftAccount {
  id: string;
  email: string;
  label: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  connectedAt: string;
}

export interface BrowserSessionVault {
  id: string;
  createdAt: number;
  lastUsedAt: number;
  imapAccounts: Map<string, StoredImapAccount>;
  microsoftAccounts: Map<string, StoredMicrosoftAccount>;
}

const globalStore = globalThis as typeof globalThis & {
  __sumMailOAuthStates?: Map<string, PendingOAuthState>;
  __sumMailBrowserSessions?: Map<string, BrowserSessionVault>;
};

const pendingStates = (globalStore.__sumMailOAuthStates ??= new Map());
const browserSessions = (globalStore.__sumMailBrowserSessions ??= new Map());

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function getRedirectUri(callbackPath: string = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  forwardedHostHeader?: string | string[] | undefined
): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  // Allow direct local dev server testing when not behind the reverse proxy
  if (
    process.env['NODE_ENV'] !== 'production' &&
    !forwardedHostHeader &&
    originHeader === 'http://localhost:3000'
  ) {
    return true;
  }
  return false;
}

export function isSecureCookieContext(forwardedProto?: string | string[] | undefined): boolean {
  const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  if (proto && proto.toLowerCase().includes('https')) return true;
  if (getAppUrl().startsWith('https://') && proto !== 'http') {
    // Only drop Secure when accessed directly over local loopback dev HTTP without a proxy
    return Boolean(proto);
  }
  return false;
}

export function buildSessionCookieOptions(
  forwardedProto?: string | string[] | undefined
): CookieOptions {
  const useSecure = isSecureCookieContext(forwardedProto);
  return {
    httpOnly: true,
    secure: useSecure,
    sameSite: useSecure ? 'none' : 'lax',
    path: '/',
    maxAge: BROWSER_SESSION_TTL_MS,
  };
}

export function buildStateCookieOptions(
  forwardedProto?: string | string[] | undefined
): CookieOptions {
  const useSecure = isSecureCookieContext(forwardedProto);
  return {
    httpOnly: true,
    secure: useSecure,
    sameSite: useSecure ? 'none' : 'lax',
    path: '/auth/callback',
    maxAge: STATE_TTL_MS,
  };
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computePkceChallenge(codeVerifier: string): string {
  return crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function createOAuthState(): {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = computePkceChallenge(codeVerifier);
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce, codeVerifier, codeChallenge };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { valid: boolean; codeVerifier?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const matches =
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!matches) return { valid: false };
  return { valid: true, codeVerifier: entry.codeVerifier };
}

function pruneBrowserSessions(now: number = Date.now()): void {
  for (const [id, vault] of browserSessions.entries()) {
    if (now - vault.lastUsedAt > BROWSER_SESSION_TTL_MS) {
      browserSessions.delete(id);
    }
  }
  while (browserSessions.size >= MAX_BROWSER_SESSIONS) {
    let oldestId: string | null = null;
    let oldestTs = Infinity;
    for (const [id, vault] of browserSessions.entries()) {
      if (vault.lastUsedAt < oldestTs) {
        oldestTs = vault.lastUsedAt;
        oldestId = id;
      }
    }
    if (!oldestId) break;
    browserSessions.delete(oldestId);
  }
}

export function getBrowserSession(
  sessionId: string | undefined,
  now: number = Date.now()
): BrowserSessionVault | null {
  if (!sessionId) return null;
  const vault = browserSessions.get(sessionId);
  if (!vault) return null;
  if (now - vault.lastUsedAt > BROWSER_SESSION_TTL_MS) {
    browserSessions.delete(sessionId);
    return null;
  }
  vault.lastUsedAt = now;
  return vault;
}

export function getOrCreateBrowserSession(
  existingSessionId: string | undefined,
  now: number = Date.now()
): { vault: BrowserSessionVault; created: boolean } {
  const existing = getBrowserSession(existingSessionId, now);
  if (existing) {
    return { vault: existing, created: false };
  }
  pruneBrowserSessions(now);
  const id = crypto.randomBytes(32).toString('base64url');
  const vault: BrowserSessionVault = {
    id,
    createdAt: now,
    lastUsedAt: now,
    imapAccounts: new Map(),
    microsoftAccounts: new Map(),
  };
  browserSessions.set(id, vault);
  return { vault, created: true };
}

export function findImapAccountInVault(
  vault: BrowserSessionVault | null,
  imapSessionId: string
): StoredImapAccount | null {
  if (!vault || !imapSessionId) return null;
  for (const account of vault.imapAccounts.values()) {
    if (account.sessionId === imapSessionId || account.id === imapSessionId) {
      return account;
    }
  }
  return null;
}

export function serializePublicSessionAccounts(vault: BrowserSessionVault | null) {
  if (!vault) return [];
  const list: Array<{
    id: string;
    provider: 'microsoft' | 'imap';
    email: string;
    label: string;
    imapSessionId?: string;
    imapHost?: string;
    imapPort?: number;
    imapSecure?: boolean;
    connectedAt: string;
  }> = [];

  for (const ms of vault.microsoftAccounts.values()) {
    list.push({
      id: ms.id,
      provider: 'microsoft',
      email: ms.email,
      label: ms.label,
      connectedAt: ms.connectedAt,
    });
  }

  for (const imap of vault.imapAccounts.values()) {
    list.push({
      id: imap.id,
      provider: 'imap',
      email: imap.email,
      label: imap.label,
      imapSessionId: imap.sessionId,
      imapHost: imap.host,
      imapPort: imap.port,
      imapSecure: imap.secure,
      connectedAt: imap.connectedAt,
    });
  }

  return list;
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'microsoft' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        provider: 'microsoft',
        error: errorMessage || 'No se pudo completar la autenticación con Microsoft.',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Autenticación completada. Esta ventana se cerrará automáticamente.'
    : 'No se pudo completar la autenticación. Puedes cerrar esta ventana e intentar de nuevo.';

  return `<!doctype html>
<html lang="es">
  <head><meta charset="utf-8" /><title>Conexión Microsoft · SUM-MAIL</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#0f172a;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
