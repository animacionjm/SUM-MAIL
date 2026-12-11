import type { EmailThread } from '../types/mail';

const DB_NAME = 'sum_mail_thread_cache_v1';
const STORE_NAME = 'messages';
const DB_VERSION = 1;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface CachedRecord {
  id: string;
  threadId: string;
  cachedAt: number;
  thread: EmailThread;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('threadId', 'threadId', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getPersistentCachedThreads(
  ids: string[]
): Promise<Map<string, EmailThread>> {
  const result = new Map<string, EmailThread>();
  if (ids.length === 0) return result;

  const db = await openCacheDb();
  if (!db) return result;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const cutoff = Date.now() - CACHE_TTL_MS;
      let pending = ids.length;

      for (const id of ids) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const record = getReq.result as CachedRecord | undefined;
          if (record && record.cachedAt >= cutoff && record.thread) {
            result.set(id, record.thread);
          }
          pending -= 1;
          if (pending === 0) resolve(result);
        };
        getReq.onerror = () => {
          pending -= 1;
          if (pending === 0) resolve(result);
        };
      }

      tx.onabort = () => resolve(result);
    } catch {
      resolve(result);
    }
  });
}

export async function savePersistentCachedThreads(
  threads: EmailThread[]
): Promise<void> {
  if (threads.length === 0) return;
  const db = await openCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const now = Date.now();
      for (const thread of threads) {
        const record: CachedRecord = {
          id: thread.id,
          threadId: thread.threadId,
          cachedAt: now,
          thread,
        };
        store.put(record);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function evictPersistentCachedThread(threadId: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index('threadId');
      const req = idx.getAllKeys(threadId);
      req.onsuccess = () => {
        const keys = req.result || [];
        for (const key of keys) {
          store.delete(key);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearPersistentThreadCache(): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
