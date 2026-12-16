// Tiny IndexedDB wrapper, usable from the service worker and extension pages
// (same extension origin, so they share the database).
import { MAX_CAPTURES, type CaptureRecord } from './shared';

const DB = 'probe';
const VERSION = 1;

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('indexedDB is undefined'));
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('captures')) db.createObjectStore('captures', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('indexedDB open blocked'));
  });
}

function tx<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('transaction aborted'));
  });
}

export async function kvPut(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'kv', 'readwrite', (s) => s.put(value, key));
  } finally {
    db.close();
  }
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  try {
    return (await tx<T>(db, 'kv', 'readonly', (s) => s.get(key) as IDBRequest<T>)) as T | undefined;
  } finally {
    db.close();
  }
}

export async function putCapture(rec: CaptureRecord): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'captures', 'readwrite', (s) => s.put(rec));
    const all = (await tx<CaptureRecord[]>(db, 'captures', 'readonly', (s) => s.getAll() as IDBRequest<CaptureRecord[]>)) ?? [];
    all.sort((a, b) => b.storedAt - a.storedAt);
    const extra = all.slice(MAX_CAPTURES);
    if (extra.length) {
      await tx(db, 'captures', 'readwrite', (s) => {
        for (const r of extra) s.delete(r.id);
      });
    }
  } finally {
    db.close();
  }
}

export async function listCaptures(): Promise<CaptureRecord[]> {
  const db = await openDb();
  try {
    const all = (await tx<CaptureRecord[]>(db, 'captures', 'readonly', (s) => s.getAll() as IDBRequest<CaptureRecord[]>)) ?? [];
    return all.sort((a, b) => b.storedAt - a.storedAt);
  } finally {
    db.close();
  }
}

export async function getCapture(id: string): Promise<CaptureRecord | undefined> {
  const db = await openDb();
  try {
    return await tx<CaptureRecord>(db, 'captures', 'readonly', (s) => s.get(id) as IDBRequest<CaptureRecord>);
  } finally {
    db.close();
  }
}

export async function clearCaptures(): Promise<void> {
  const db = await openDb();
  try {
    await tx(db, 'captures', 'readwrite', (s) => s.clear());
  } finally {
    db.close();
  }
}
