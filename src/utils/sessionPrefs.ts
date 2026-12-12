import type { ConnectedAccount, MailProviderType } from '../types/mail.ts';
import type { StorageLike } from './accountScope.ts';

export type RememberedSection = 'inbox' | 'summary' | 'whitelist' | 'blacklist' | 'logs';

export interface RememberedGmailProfile {
  id: string;
  email: string;
  label: string;
  connectedAt: string;
}

export interface PersistedSessionPrefs {
  activeSection: RememberedSection;
  activeAccountId: string | null;
  rememberedGmailAccounts: RememberedGmailProfile[];
}

export const SESSION_PREFS_STORAGE_KEY = 'sum_mail_session_prefs_v1';

const VALID_SECTIONS = new Set<RememberedSection>([
  'inbox',
  'summary',
  'whitelist',
  'blacklist',
  'logs',
]);

export function normalizeRememberedSection(raw: unknown): RememberedSection {
  if (typeof raw === 'string' && VALID_SECTIONS.has(raw as RememberedSection)) {
    return raw as RememberedSection;
  }
  return 'inbox';
}

export function loadSessionPrefs(storage: StorageLike): PersistedSessionPrefs {
  try {
    const raw = storage.getItem(SESSION_PREFS_STORAGE_KEY);
    if (!raw) {
      return {
        activeSection: 'inbox',
        activeAccountId: null,
        rememberedGmailAccounts: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedSessionPrefs>;
    const seen = new Set<string>();
    const rememberedGmailAccounts: RememberedGmailProfile[] = [];
    if (Array.isArray(parsed.rememberedGmailAccounts)) {
      for (const item of parsed.rememberedGmailAccounts) {
        if (!item || typeof item.email !== 'string') continue;
        const email = item.email.trim().toLowerCase();
        if (!email || !email.includes('@')) continue;
        const id = `gmail:${email}`;
        if (seen.has(id)) continue;
        seen.add(id);
        rememberedGmailAccounts.push({
          id,
          email,
          label: typeof item.label === 'string' && item.label.trim() ? item.label : 'Google / Gmail',
          connectedAt:
            typeof item.connectedAt === 'string' && item.connectedAt
              ? item.connectedAt
              : new Date().toISOString(),
        });
      }
    }

    return {
      activeSection: normalizeRememberedSection(parsed.activeSection),
      activeAccountId:
        typeof parsed.activeAccountId === 'string' && parsed.activeAccountId.trim()
          ? parsed.activeAccountId.trim()
          : null,
      rememberedGmailAccounts,
    };
  } catch {
    return {
      activeSection: 'inbox',
      activeAccountId: null,
      rememberedGmailAccounts: [],
    };
  }
}

export function saveSessionPrefs(
  storage: StorageLike,
  prefs: PersistedSessionPrefs
): void {
  try {
    // Only store non-sensitive UI preferences and public Gmail account metadata (never tokens or passwords).
    const payload: PersistedSessionPrefs = {
      activeSection: normalizeRememberedSection(prefs.activeSection),
      activeAccountId: prefs.activeAccountId || null,
      rememberedGmailAccounts: prefs.rememberedGmailAccounts.map((acc) => ({
        id: acc.id,
        email: acc.email.trim().toLowerCase(),
        label: acc.label || 'Google / Gmail',
        connectedAt: acc.connectedAt,
      })),
    };
    storage.setItem(SESSION_PREFS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeRestoredAccounts(
  existing: ConnectedAccount[],
  serverAccounts: ConnectedAccount[]
): ConnectedAccount[] {
  const byId = new Map<string, ConnectedAccount>();
  // Keep Gmail profiles from existing state (client-side Google OAuth)
  for (const acc of existing) {
    if (acc.provider === 'gmail') {
      byId.set(acc.id, acc);
    }
  }
  // Authoritative server-restored sessions for Microsoft & IMAP
  for (const acc of serverAccounts) {
    byId.set(acc.id, acc);
  }
  return Array.from(byId.values());
}

export function getProviderShortLabel(provider: MailProviderType): string {
  if (provider === 'gmail') return 'Gmail';
  if (provider === 'microsoft') return 'Outlook';
  return 'IMAP';
}
