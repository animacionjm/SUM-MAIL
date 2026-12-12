import { EmailThread } from '../types/mail';
import { IMAP_INITIAL_UNREAD_LIMIT } from '../utils/imapHelpers';
import { postApiJson } from './gmailClient';

export interface ImapConnectParams {
  email: string;
  username?: string;
  password: string;
  host: string;
  port: number;
  secure: boolean;
  label?: string;
}

export interface ImapConnectResponse {
  sessionId: string;
  email: string;
  host: string;
  port: number;
  secure: boolean;
}

export interface ImapUnreadResponse {
  threads: EmailThread[];
  remainingUids: number[];
  totalRemainingCount: number;
}

export async function connectImapAccount(
  params: ImapConnectParams
): Promise<ImapConnectResponse> {
  return postApiJson<ImapConnectResponse>('/api/imap/connect', params, {
    timeoutMs: 28_000,
    maxRetries: 0,
  });
}

export async function disconnectImapAccount(sessionId: string): Promise<void> {
  try {
    await postApiJson<{ ok: boolean }>(
      '/api/imap/disconnect',
      { sessionId },
      { timeoutMs: 10_000, maxRetries: 0 }
    );
  } catch {
    // Ignore disconnect cleanup errors
  }
}

export async function fetchImapUnreadThreads(
  sessionId: string,
  limit: number = IMAP_INITIAL_UNREAD_LIMIT,
  uids?: number[]
): Promise<ImapUnreadResponse> {
  return postApiJson<ImapUnreadResponse>(
    '/api/imap/unread',
    uids && uids.length > 0 ? { sessionId, uids } : { sessionId, limit },
    { timeoutMs: 60_000, maxRetries: 0 }
  );
}

export async function executeImapActions(
  sessionId: string,
  actions: Array<{ threadId: string; action: 'LABEL_AND_SUMMARIZE' | 'TRASH' | 'SPAM' }>
): Promise<{
  results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
}> {
  return postApiJson<{
    results: Array<{ threadId: string; action: string; ok: boolean; error?: string }>;
  }>('/api/imap/actions', { sessionId, actions }, { timeoutMs: 45_000, maxRetries: 0 });
}
