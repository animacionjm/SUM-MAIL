import { EmailThread } from '../types/mail';
import { postApiJson } from './gmailClient';

export interface ImapConnectParams {
  email: string;
  password: string;
  host: string;
  port: number;
  secure: boolean;
}

export interface ImapConnectResponse {
  sessionId: string;
  email: string;
  host: string;
  port: number;
  secure: boolean;
}

export async function connectImapAccount(
  params: ImapConnectParams
): Promise<ImapConnectResponse> {
  return postApiJson<ImapConnectResponse>('/api/imap/connect', params);
}

export async function disconnectImapAccount(sessionId: string): Promise<void> {
  try {
    await postApiJson<{ ok: boolean }>('/api/imap/disconnect', { sessionId });
  } catch {
    // Ignore disconnect cleanup errors
  }
}

export async function fetchImapUnreadThreads(
  sessionId: string,
  limit: number = 150
): Promise<{ threads: EmailThread[]; totalRemainingCount: number }> {
  return postApiJson<{ threads: EmailThread[]; totalRemainingCount: number }>(
    '/api/imap/unread',
    { sessionId, limit }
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
  }>('/api/imap/actions', { sessionId, actions });
}
