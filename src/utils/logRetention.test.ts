import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LOG_MAX_ENTRIES,
  DEFAULT_LOG_RETENTION_DAYS,
  getRetentionOptionLabel,
  normalizeLogRetentionDays,
  stampAndPruneLogs,
} from './logRetention';
import type { ActivityLogEntry } from '../types/mail';

function makeEntry(
  id: string,
  overrides: Partial<ActivityLogEntry> = {}
): ActivityLogEntry {
  return {
    id,
    timestamp: '09:00',
    tag: 'GUARDADO PARA RESUMEN',
    from: 'aviso@empresa.mx',
    subject: `Asunto ${id}`,
    detail: 'Detalle de prueba',
    ...overrides,
  };
}

test('stampAndPruneLogs prunes entries older than retentionDays and preserves threat/spam counts', () => {
  const now = 1_770_000_000_000;
  const dayMs = 24 * 60 * 60 * 1000;

  const logs: ActivityLogEntry[] = [
    makeEntry('fresh-1', { createdAt: now - 2 * dayMs, tag: 'ELIMINADO - PHISHING' }),
    makeEntry('fresh-2', { createdAt: now - 6 * dayMs, tag: 'GUARDADO PARA RESUMEN' }),
    makeEntry('old-phish', { createdAt: now - 8 * dayMs, tag: 'ELIMINADO - PHISHING' }),
    makeEntry('old-spam', { createdAt: now - 10 * dayMs, tag: 'SPAM - PROMOCIÓN' }),
    makeEntry('old-info', { createdAt: now - 12 * dayMs, tag: 'OMITIDO - YA ETIQUETADO' }),
  ];

  const result = stampAndPruneLogs(logs, {
    retentionDays: 7,
    maxEntries: 150,
    nowMs: now,
  });

  assert.deepEqual(
    result.keptLogs.map((l) => l.id),
    ['fresh-1', 'fresh-2']
  );
  assert.equal(result.prunedCount, 3);
  assert.equal(result.prunedThreatSpamCount, 2);
  assert.equal(result.didNormalizeTimestamps, false);
});

test('stampAndPruneLogs enforces maxEntries cap and accumulates pruned threat/spam count', () => {
  const now = 1_770_000_000_000;
  const logs: ActivityLogEntry[] = Array.from({ length: 160 }, (_, idx) =>
    makeEntry(`log-${idx}`, {
      createdAt: now - idx * 1000,
      tag: idx >= 155 ? 'LISTA NEGRA' : 'GUARDADO PARA RESUMEN',
    })
  );

  const result = stampAndPruneLogs(logs, {
    retentionDays: DEFAULT_LOG_RETENTION_DAYS,
    maxEntries: DEFAULT_LOG_MAX_ENTRIES,
    nowMs: now,
  });

  assert.equal(result.keptLogs.length, 150);
  assert.equal(result.prunedCount, 10);
  assert.equal(result.prunedThreatSpamCount, 5);
});

test('stampAndPruneLogs stamps legacy logs lacking createdAt so they start retention cleanly', () => {
  const now = 1_770_000_000_000;
  const legacy = [makeEntry('legacy-1')];

  const firstRun = stampAndPruneLogs(legacy, { retentionDays: 1, nowMs: now });
  assert.equal(firstRun.keptLogs.length, 1);
  assert.equal(firstRun.keptLogs[0].createdAt, now);
  assert.equal(firstRun.didNormalizeTimestamps, true);
  assert.equal(firstRun.prunedCount, 0);

  // Two days later, the stamped entry expires cleanly under 1-day retention
  const laterRun = stampAndPruneLogs(firstRun.keptLogs, {
    retentionDays: 1,
    nowMs: now + 2 * 24 * 60 * 60 * 1000,
  });
  assert.equal(laterRun.keptLogs.length, 0);
  assert.equal(laterRun.prunedCount, 1);
});

test('normalizeLogRetentionDays and getRetentionOptionLabel validate supported intervals', () => {
  assert.equal(normalizeLogRetentionDays(1), 1);
  assert.equal(normalizeLogRetentionDays('3'), 3);
  assert.equal(normalizeLogRetentionDays(99), 7);
  assert.equal(getRetentionOptionLabel(1), 'Cada 24 horas');
  assert.equal(getRetentionOptionLabel(30), 'Cada 30 días');
});
