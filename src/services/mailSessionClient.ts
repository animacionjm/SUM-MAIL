import type { ConnectedAccount, EmailThread } from '../types/mail';
import { parseApiJsonOrThrow } from '../utils/apiResponse';
import { postApiJson } from './gmailClient';

export interface MicrosoftOAuthStatus {
  configured: boolean;
  redirectUri: string;
}

export async function fetchSavedServerSessions(): Promise<ConnectedAccount[]> {
  const response = await fetch('/api/sessions', {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const text = await response.text();
  const data = parseApiJsonOrThrow<{ accounts?: ConnectedAccount[] }>(
    response.status,
    text,
    response.headers.get('content-type') || ''
  );
  if (!response.ok) return [];
  return Array.isArray(data.accounts) ? data.accounts : [];
}

export async function fetchMicrosoftOAuthStatus(): Promise<MicrosoftOAuthStatus> {
  const fallback: MicrosoftOAuthStatus = {
    configured: false,
    redirectUri: `${window.location.origin}/auth/callback`,
  };
  try {
    const response = await fetch('/api/auth/microsoft/status', {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const text = await response.text();
    const data = parseApiJsonOrThrow<MicrosoftOAuthStatus>(
      response.status,
      text,
      response.headers.get('content-type') || ''
    );
    if (!response.ok) return fallback;
    return {
      configured: Boolean(data.configured),
      redirectUri: data.redirectUri || fallback.redirectUri,
    };
  } catch {
    return fallback;
  }
}

export async function fetchMicrosoftAuthUrl(): Promise<string> {
  const response = await fetch('/api/auth/url', {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const text = await response.text();
  const data = parseApiJsonOrThrow<{ url?: string; error?: string }>(
    response.status,
    text,
    response.headers.get('content-type') || ''
  );
  if (!response.ok || !data.url) {
    throw new Error(
      data.error || 'No se pudo iniciar la autorización con Microsoft.'
    );
  }
  return data.url;
}

export async function fetchMicrosoftUnreadThreads(
  accountId: string,
  nextLink?: string
): Promise<{
  threads: EmailThread[];
  nextLink: string | null;
  totalRemainingCount: number;
}> {
  return postApiJson<{
    threads: EmailThread[];
    nextLink: string | null;
    totalRemainingCount: number;
  }>(
    '/api/microsoft/unread',
    nextLink ? { accountId, nextLink } : { accountId },
    { timeoutMs: 35_000, maxRetries: 0 }
  );
}

export async function executeMicrosoftActions(
  accountId: string,
  actions: Array<{ threadId: string; action: 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM' }>
): Promise<{
  results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
}> {
  return postApiJson<{
    results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
  }>('/api/microsoft/actions', { accountId, actions }, { timeoutMs: 40_000, maxRetries: 0 });
}

export async function disconnectMicrosoftAccount(accountId: string): Promise<void> {
  try {
    await postApiJson<{ ok: boolean }>(
      '/api/microsoft/disconnect',
      { accountId },
      { timeoutMs: 10_000, maxRetries: 0 }
    );
  } catch {
    // Ignore disconnect cleanup errors
  }
}
