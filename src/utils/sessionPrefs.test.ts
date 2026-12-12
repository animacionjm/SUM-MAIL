import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getProviderShortLabel,
  loadSessionPrefs,
  mergeRestoredAccounts,
  normalizeRememberedSection,
  saveSessionPrefs,
  SESSION_PREFS_STORAGE_KEY,
} from './sessionPrefs.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test('normalizeRememberedSection falls back to inbox on invalid values', () => {
  assert.equal(normalizeRememberedSection('summary'), 'summary');
  assert.equal(normalizeRememberedSection('logs'), 'logs');
  assert.equal(normalizeRememberedSection('invalid'), 'inbox');
  assert.equal(normalizeRememberedSection(null), 'inbox');
});

test('saveSessionPrefs and loadSessionPrefs round-trip section, accountId, and deduplicated Gmail profiles', () => {
  const storage = createMemoryStorage();
  saveSessionPrefs(storage, {
    activeSection: 'summary',
    activeAccountId: 'microsoft:ana@outlook.com',
    rememberedGmailAccounts: [
      {
        id: 'gmail:User@Gmail.com',
        email: 'User@Gmail.com',
        label: 'Google / Gmail',
        connectedAt: '2026-12-11T00:00:00.000Z',
      },
      {
        id: 'gmail:user@gmail.com',
        email: 'user@gmail.com',
        label: 'Google / Gmail',
        connectedAt: '2026-12-11T00:00:00.000Z',
      },
    ],
  });

  const loaded = loadSessionPrefs(storage);
  assert.equal(loaded.activeSection, 'summary');
  assert.equal(loaded.activeAccountId, 'microsoft:ana@outlook.com');
  assert.equal(loaded.rememberedGmailAccounts.length, 1);
  assert.equal(loaded.rememberedGmailAccounts[0].email, 'user@gmail.com');
});

test('loadSessionPrefs handles corrupt storage cleanly', () => {
  const storage = createMemoryStorage();
  storage.setItem(SESSION_PREFS_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(loadSessionPrefs(storage), {
    activeSection: 'inbox',
    activeAccountId: null,
    rememberedGmailAccounts: [],
  });
});

test('mergeRestoredAccounts preserves remembered Gmail profiles and replaces server sessions authoritatively', () => {
  const merged = mergeRestoredAccounts(
    [
      {
        id: 'gmail:a@gmail.com',
        provider: 'gmail',
        email: 'a@gmail.com',
        label: 'Google / Gmail',
        connectedAt: '2026-12-11T00:00:00.000Z',
      },
      {
        id: 'imap:stale@yahoo.com',
        provider: 'imap',
        email: 'stale@yahoo.com',
        label: 'Yahoo Mail (IMAP)',
        connectedAt: '2026-12-10T00:00:00.000Z',
      },
    ],
    [
      {
        id: 'microsoft:b@outlook.com',
        provider: 'microsoft',
        email: 'b@outlook.com',
        label: 'Outlook / Microsoft',
        connectedAt: '2026-12-11T01:00:00.000Z',
      },
    ]
  );

  assert.deepEqual(
    merged.map((a) => a.id),
    ['gmail:a@gmail.com', 'microsoft:b@outlook.com']
  );
  assert.equal(getProviderShortLabel('gmail'), 'Gmail');
  assert.equal(getProviderShortLabel('microsoft'), 'Outlook');
  assert.equal(getProviderShortLabel('imap'), 'IMAP');
});
