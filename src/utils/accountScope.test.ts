import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getAccountMetricsSummary,
  LEGACY_CLAIM_KEY,
  LEGACY_STORAGE_KEYS,
  loadScopedAccountData,
  readAccountQuickStats,
  saveScopedAccountData,
  scopePrefix,
  StorageLike,
} from './accountScope';
import type { ActivityLogEntry, DailySummaryItem } from '../types/mail';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeSummary(id: string): DailySummaryItem {
  return {
    id,
    threadId: `thread-${id}`,
    remitente: 'remitente@empresa.com',
    asunto: `Asunto ${id}`,
    resumen: 'Resumen de prueba',
    enlace: 'https://mail.google.com',
    fecha: '11 dic 2026, 00:30',
    dateKey: '2026-12-11',
    origen: 'gemini',
    categoria: 'IMPORTANTE',
  };
}

function makeLog(id: string, tag: ActivityLogEntry['tag']): ActivityLogEntry {
  return {
    id,
    timestamp: '00:30',
    tag,
    from: 'alerta@ejemplo.com',
    subject: `Sujeto ${id}`,
    detail: 'Detalle',
  };
}

test('loadScopedAccountData isolates summaries and phishing/spam counts per account', () => {
  const storage = createMemoryStorage();

  // Account 1 saves 2 summaries and 3 filtered phishing/spam logs
  saveScopedAccountData(storage, 'gmail:uno@gmail.com', {
    whitelist: [],
    blacklist: [],
    summaries: [makeSummary('1'), makeSummary('2')],
    logs: [
      makeLog('l1', 'ELIMINADO - PHISHING'),
      makeLog('l2', 'SPAM - PROMOCIÓN'),
      makeLog('l3', 'LISTA NEGRA'),
      makeLog('l4', 'GUARDADO PARA RESUMEN'),
    ],
    digest: null,
  });

  // Account 2 saves 1 summary and 0 filtered logs
  saveScopedAccountData(storage, 'imap:dos@outlook.com', {
    whitelist: [],
    blacklist: [],
    summaries: [makeSummary('3')],
    logs: [makeLog('l5', 'GUARDADO PARA RESUMEN')],
    digest: null,
  });

  const stats1 = readAccountQuickStats(storage, 'gmail:uno@gmail.com');
  const stats2 = readAccountQuickStats(storage, 'imap:dos@outlook.com');
  const stats3 = readAccountQuickStats(storage, 'gmail:tres@gmail.com');

  assert.deepEqual(stats1, { summarizedCount: 2, filteredThreatSpamCount: 3 });
  assert.deepEqual(stats2, { summarizedCount: 1, filteredThreatSpamCount: 0 });
  assert.deepEqual(stats3, { summarizedCount: 0, filteredThreatSpamCount: 0 });
});

test('legacy v1 data is claimed by first account only and never leaks to second account', () => {
  const legacySummaries = JSON.stringify([makeSummary('legacy-1')]);
  const legacyLogs = JSON.stringify([makeLog('legacy-log', 'ELIMINADO - PHISHING')]);

  const storage = createMemoryStorage({
    [LEGACY_STORAGE_KEYS.summaries]: legacySummaries,
    [LEGACY_STORAGE_KEYS.logs]: legacyLogs,
  });

  const first = loadScopedAccountData(storage, 'gmail:primera@gmail.com');
  assert.equal(first.summaries.length, 1);
  assert.equal(first.logs.length, 1);
  assert.equal(storage.getItem(LEGACY_CLAIM_KEY), 'gmail:primera@gmail.com');

  // Second account must start fresh at 0
  const second = loadScopedAccountData(storage, 'gmail:segunda@gmail.com');
  assert.equal(second.summaries.length, 0);
  assert.equal(second.logs.length, 0);
});

test('heals duplicate legacy v1 copy if previously written to a second account v2 key', () => {
  const legacySummaries = JSON.stringify([makeSummary('legacy-1')]);
  const legacyLogs = JSON.stringify([makeLog('legacy-log', 'SPAM - PROMOCIÓN')]);
  const prefix2 = scopePrefix('gmail:segunda@gmail.com');

  const storage = createMemoryStorage({
    [LEGACY_STORAGE_KEYS.summaries]: legacySummaries,
    [LEGACY_STORAGE_KEYS.logs]: legacyLogs,
    [LEGACY_CLAIM_KEY]: 'gmail:primera@gmail.com',
    [`${prefix2}:summaries`]: legacySummaries,
    [`${prefix2}:logs`]: legacyLogs,
  });

  const healedSecond = loadScopedAccountData(storage, 'gmail:segunda@gmail.com');
  assert.deepEqual(
    getAccountMetricsSummary(healedSecond.summaries, healedSecond.logs),
    { summarizedCount: 0, filteredThreatSpamCount: 0 }
  );
});

test('loadScopedAccountData automatically prunes expired logs while preserving filteredThreatSpamCount', () => {
  const storage = createMemoryStorage();
  const dayMs = 24 * 60 * 60 * 1000;
  const baseNow = 1_770_000_000_000;

  saveScopedAccountData(storage, 'gmail:auto@gmail.com', {
    whitelist: [],
    blacklist: [],
    summaries: [makeSummary('s1')],
    logRetentionDays: 3,
    archivedThreatSpamCount: 0,
    logs: [
      { ...makeLog('recent', 'GUARDADO PARA RESUMEN'), createdAt: baseNow - dayMs },
      { ...makeLog('expired-phish', 'ELIMINADO - PHISHING'), createdAt: baseNow - 5 * dayMs },
      { ...makeLog('expired-spam', 'SPAM - PROMOCIÓN'), createdAt: baseNow - 6 * dayMs },
    ],
    digest: null,
  });

  const reloaded = loadScopedAccountData(storage, 'gmail:auto@gmail.com', baseNow);
  assert.deepEqual(
    reloaded.logs.map((l) => l.id),
    ['recent']
  );
  assert.equal(reloaded.logRetentionDays, 3);
  assert.equal(reloaded.archivedThreatSpamCount, 2);
  assert.deepEqual(
    getAccountMetricsSummary(
      reloaded.summaries,
      reloaded.logs,
      reloaded.archivedThreatSpamCount
    ),
    { summarizedCount: 1, filteredThreatSpamCount: 2 }
  );
});
