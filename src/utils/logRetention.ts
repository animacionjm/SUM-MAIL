import type { ActivityLogEntry, LogRetentionDays } from '../types/mail';

export const DEFAULT_LOG_RETENTION_DAYS: LogRetentionDays = 7;
export const DEFAULT_LOG_MAX_ENTRIES = 150;
const DAY_MS = 24 * 60 * 60 * 1000;

export const LOG_RETENTION_OPTIONS: Array<{ days: LogRetentionDays; label: string }> = [
  { days: 1, label: 'Cada 24 horas' },
  { days: 3, label: 'Cada 3 días' },
  { days: 7, label: 'Cada 7 días' },
  { days: 30, label: 'Cada 30 días' },
];

export function normalizeLogRetentionDays(value: unknown): LogRetentionDays {
  const num = Number(value);
  if (num === 1 || num === 3 || num === 7 || num === 30) {
    return num;
  }
  return DEFAULT_LOG_RETENTION_DAYS;
}

export function getRetentionOptionLabel(days: LogRetentionDays): string {
  return (
    LOG_RETENTION_OPTIONS.find((opt) => opt.days === days)?.label || 'Cada 7 días'
  );
}

export function isThreatOrSpamLog(entry: Pick<ActivityLogEntry, 'tag'>): boolean {
  return (
    entry.tag === 'ELIMINADO - PHISHING' ||
    entry.tag === 'LISTA NEGRA' ||
    entry.tag === 'SPAM - PROMOCIÓN'
  );
}

export function countThreatSpamLogs(entries: ActivityLogEntry[]): number {
  let count = 0;
  for (const entry of entries) {
    if (isThreatOrSpamLog(entry)) count += 1;
  }
  return count;
}

/**
 * Stamps missing createdAt timestamps on legacy entries and prunes logs that exceed
 * the retention age window or max entry cap. Preserves count of pruned threat/spam entries
 * so per-account filtered KPI totals stay accurate.
 */
export function stampAndPruneLogs(
  logs: ActivityLogEntry[],
  options?: {
    retentionDays?: LogRetentionDays;
    maxEntries?: number;
    nowMs?: number;
  }
): {
  keptLogs: ActivityLogEntry[];
  prunedCount: number;
  prunedThreatSpamCount: number;
  didNormalizeTimestamps: boolean;
} {
  const retentionDays = normalizeLogRetentionDays(
    options?.retentionDays ?? DEFAULT_LOG_RETENTION_DAYS
  );
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_LOG_MAX_ENTRIES);
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = retentionDays * DAY_MS;

  let didNormalizeTimestamps = false;
  const normalized: ActivityLogEntry[] = logs.map((entry) => {
    if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
      return entry;
    }
    didNormalizeTimestamps = true;
    return { ...entry, createdAt: nowMs };
  });

  const withinAge: ActivityLogEntry[] = [];
  let prunedCount = 0;
  let prunedThreatSpamCount = 0;

  for (const entry of normalized) {
    const ageMs = nowMs - (entry.createdAt ?? nowMs);
    if (ageMs > maxAgeMs) {
      prunedCount += 1;
      if (isThreatOrSpamLog(entry)) {
        prunedThreatSpamCount += 1;
      }
    } else {
      withinAge.push(entry);
    }
  }

  if (withinAge.length <= maxEntries) {
    return {
      keptLogs: withinAge,
      prunedCount,
      prunedThreatSpamCount,
      didNormalizeTimestamps,
    };
  }

  const keptLogs = withinAge.slice(0, maxEntries);
  const cappedOut = withinAge.slice(maxEntries);
  prunedCount += cappedOut.length;
  prunedThreatSpamCount += countThreatSpamLogs(cappedOut);

  return {
    keptLogs,
    prunedCount,
    prunedThreatSpamCount,
    didNormalizeTimestamps,
  };
}
