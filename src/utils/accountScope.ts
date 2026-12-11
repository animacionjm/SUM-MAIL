import type {
  ActivityLogEntry,
  BlacklistEntry,
  DailyDigestReport,
  DailySummaryItem,
  LogRetentionDays,
  WhitelistEntry,
} from '../types/mail';
import {
  countThreatSpamLogs,
  DEFAULT_LOG_MAX_ENTRIES,
  DEFAULT_LOG_RETENTION_DAYS,
  normalizeLogRetentionDays,
  stampAndPruneLogs,
} from './logRetention';

export const LEGACY_STORAGE_KEYS = {
  whitelist: 'sum_mail_whitelist_v1',
  blacklist: 'sum_mail_blacklist_v1',
  summaries: 'sum_mail_summaries_v1',
  logs: 'sum_mail_logs_v1',
} as const;

export const STORAGE_PREFIX = 'sum_mail_v2';
export const LEGACY_CLAIM_KEY = 'sum_mail_legacy_claimed_by';

export interface ScopedAccountData {
  whitelist: WhitelistEntry[];
  blacklist: BlacklistEntry[];
  summaries: DailySummaryItem[];
  logs: ActivityLogEntry[];
  digest: DailyDigestReport | null;
  logRetentionDays?: LogRetentionDays;
  archivedThreatSpamCount?: number;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export function scopePrefix(scopeId: string | null): string {
  const safe = (scopeId || 'default').replace(/[^a-zA-Z0-9._:@-]/g, '_');
  return `${STORAGE_PREFIX}:${safe}`;
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getAccountMetricsSummary(
  summaries: DailySummaryItem[],
  logs: ActivityLogEntry[],
  archivedThreatSpamCount: number = 0
): {
  summarizedCount: number;
  filteredThreatSpamCount: number;
} {
  const filteredThreatSpamCount =
    countThreatSpamLogs(logs) + Math.max(0, Number(archivedThreatSpamCount) || 0);

  return {
    summarizedCount: summaries.length,
    filteredThreatSpamCount,
  };
}

export function loadScopedAccountData(
  storage: StorageLike,
  scopeId: string | null,
  nowMs: number = Date.now()
): ScopedAccountData {
  const prefix = scopePrefix(scopeId);
  const claimedBy = storage.getItem(LEGACY_CLAIM_KEY);

  const rawV2Whitelist = storage.getItem(`${prefix}:whitelist`);
  const rawV2Blacklist = storage.getItem(`${prefix}:blacklist`);
  const rawV2Summaries = storage.getItem(`${prefix}:summaries`);
  const rawV2Logs = storage.getItem(`${prefix}:logs`);
  const rawV2Digest = storage.getItem(`${prefix}:digest`);

  const legacyWhitelist = storage.getItem(LEGACY_STORAGE_KEYS.whitelist);
  const legacyBlacklist = storage.getItem(LEGACY_STORAGE_KEYS.blacklist);
  const legacySummaries = storage.getItem(LEGACY_STORAGE_KEYS.summaries);
  const legacyLogs = storage.getItem(LEGACY_STORAGE_KEYS.logs);

  const hasLegacy = Boolean(
    legacyWhitelist || legacyBlacklist || legacySummaries || legacyLogs
  );

  // Determine whether this scope is allowed to inherit legacy v1 data.
  // Only the very first real account (or unclaimed default) may claim legacy once;
  // all other accounts start strictly isolated at empty arrays (0 counts).
  let canUseLegacy = false;
  if (scopeId === null) {
    canUseLegacy = !claimedBy;
  } else if (!claimedBy) {
    if (hasLegacy) {
      try {
        storage.setItem(LEGACY_CLAIM_KEY, scopeId);
      } catch {
        // Ignore storage errors
      }
      canUseLegacy = true;
    }
  } else if (claimedBy === scopeId) {
    canUseLegacy = true;
  }

  const resolveList = <T>(
    v2Raw: string | null,
    legacyRaw: string | null,
    v2Key: string
  ): T[] => {
    if (v2Raw !== null) {
      // Heal previously leaked copies where another account accidentally saved
      // an exact duplicate of legacy v1 data before per-account isolation existed.
      if (
        scopeId !== null &&
        claimedBy &&
        claimedBy !== scopeId &&
        legacyRaw !== null &&
        v2Raw === legacyRaw
      ) {
        try {
          storage.setItem(v2Key, '[]');
        } catch {
          // Ignore storage errors
        }
        return [];
      }
      return safeParseJson<T[]>(v2Raw, []);
    }

    if (canUseLegacy && legacyRaw !== null) {
      return safeParseJson<T[]>(legacyRaw, []);
    }

    return [];
  };

  const whitelist = resolveList<WhitelistEntry>(
    rawV2Whitelist,
    legacyWhitelist,
    `${prefix}:whitelist`
  );
  const blacklist = resolveList<BlacklistEntry>(
    rawV2Blacklist,
    legacyBlacklist,
    `${prefix}:blacklist`
  );
  const summaries = resolveList<DailySummaryItem>(
    rawV2Summaries,
    legacySummaries,
    `${prefix}:summaries`
  );
  const rawLogs = resolveList<ActivityLogEntry>(
    rawV2Logs,
    legacyLogs,
    `${prefix}:logs`
  );
  const digest = safeParseJson<DailyDigestReport | null>(rawV2Digest, null);

  const rawRetention = storage.getItem(`${prefix}:logRetentionDays`);
  const logRetentionDays =
    rawRetention !== null
      ? normalizeLogRetentionDays(rawRetention)
      : DEFAULT_LOG_RETENTION_DAYS;

  const rawArchivedCount = Number(
    storage.getItem(`${prefix}:archivedThreatSpamCount`) || 0
  );
  let archivedThreatSpamCount =
    Number.isFinite(rawArchivedCount) && rawArchivedCount > 0 ? rawArchivedCount : 0;

  const pruned = stampAndPruneLogs(rawLogs, {
    retentionDays: logRetentionDays,
    maxEntries: DEFAULT_LOG_MAX_ENTRIES,
    nowMs,
  });

  if (pruned.prunedThreatSpamCount > 0) {
    archivedThreatSpamCount += pruned.prunedThreatSpamCount;
  }

  if (pruned.prunedCount > 0 || pruned.didNormalizeTimestamps) {
    try {
      storage.setItem(`${prefix}:logs`, JSON.stringify(pruned.keptLogs));
      if (pruned.prunedThreatSpamCount > 0) {
        storage.setItem(
          `${prefix}:archivedThreatSpamCount`,
          String(archivedThreatSpamCount)
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  return {
    whitelist,
    blacklist,
    summaries,
    logs: pruned.keptLogs,
    digest,
    logRetentionDays,
    archivedThreatSpamCount,
  };
}

export function saveScopedAccountData(
  storage: StorageLike,
  scopeId: string | null,
  data: ScopedAccountData
): void {
  const prefix = scopePrefix(scopeId);
  try {
    storage.setItem(`${prefix}:whitelist`, JSON.stringify(data.whitelist));
    storage.setItem(`${prefix}:blacklist`, JSON.stringify(data.blacklist));
    storage.setItem(`${prefix}:summaries`, JSON.stringify(data.summaries));
    storage.setItem(`${prefix}:logs`, JSON.stringify(data.logs));
    storage.setItem(
      `${prefix}:logRetentionDays`,
      String(normalizeLogRetentionDays(data.logRetentionDays))
    );
    storage.setItem(
      `${prefix}:archivedThreatSpamCount`,
      String(Math.max(0, Number(data.archivedThreatSpamCount) || 0))
    );
    if (data.digest) {
      storage.setItem(`${prefix}:digest`, JSON.stringify(data.digest));
    } else if (storage.removeItem) {
      storage.removeItem(`${prefix}:digest`);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function readAccountQuickStats(
  storage: StorageLike,
  accountId: string
): { summarizedCount: number; filteredThreatSpamCount: number } {
  const data = loadScopedAccountData(storage, accountId);
  return getAccountMetricsSummary(
    data.summaries,
    data.logs,
    data.archivedThreatSpamCount || 0
  );
}
