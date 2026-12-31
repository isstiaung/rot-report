// Extension-origin IndexedDB. The service worker and the extension pages share it.
// Stores:
//   buffer  records waiting for upload, keyed by their merge key (records.md)
//   kv      settings cache, definitions (last-good), misc
//   rv/ri/rs  local rollup: visits, items, spans, each with a `day` index (rollup.ts)

export const DB_NAME = 'rotreport';
const DB_VERSION = 1;

export function openDb(factory: IDBFactory = globalThis.indexedDB, name = DB_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!factory) return reject(new Error('IndexedDB is not available'));
    const req = factory.open(name, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('buffer')) db.createObjectStore('buffer', { keyPath: 'key' }).createIndex('at', 'at');
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      for (const s of ['rv', 'ri', 'rs']) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'key' }).createIndex('day', 'day');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
}

export function reqP<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export function txDone(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('transaction aborted'));
  });
}

/** Lazily opened, shared connection. Reopens if the browser closes it. */
export class Db {
  private p: Promise<IDBDatabase> | null = null;
  constructor(private factory: IDBFactory = globalThis.indexedDB, private name = DB_NAME) {}

  get(): Promise<IDBDatabase> {
    if (!this.p) {
      this.p = openDb(this.factory, this.name).then((db) => {
        db.onclose = () => (this.p = null);
        db.onversionchange = () => {
          db.close();
          this.p = null;
        };
        return db;
      });
      this.p.catch(() => (this.p = null));
    }
    return this.p;
  }

  async kvGet<T>(key: string): Promise<T | undefined> {
    const db = await this.get();
    return (await reqP(db.transaction('kv').objectStore('kv').get(key))) as T | undefined;
  }

  async kvPut(key: string, value: unknown): Promise<void> {
    const db = await this.get();
    const t = db.transaction('kv', 'readwrite');
    t.objectStore('kv').put(value, key);
    await txDone(t);
  }

  async kvDelete(key: string): Promise<void> {
    const db = await this.get();
    const t = db.transaction('kv', 'readwrite');
    t.objectStore('kv').delete(key);
    await txDone(t);
  }

  async clearAll(): Promise<void> {
    const db = await this.get();
    const stores = ['buffer', 'kv', 'rv', 'ri', 'rs'];
    const t = db.transaction(stores, 'readwrite');
    for (const s of stores) t.objectStore(s).clear();
    await txDone(t);
  }
}
