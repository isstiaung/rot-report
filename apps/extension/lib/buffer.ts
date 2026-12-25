// The upload buffer: one row per merge key, merged locally (merge.ts). Rows carry a revision so
// an upload only deletes what it actually sent: a heartbeat that lands mid-upload survives.
import type { CaptureRecord } from '@rot-report/core';
import type { Db } from './idb';
import { reqP, txDone } from './idb';
import { mergeKey, mergeRecord } from './merge';
import { coveredByAny } from './tombstones';
import type { Tombstone } from './types';

export interface BufferEntry {
  key: string;
  rec: CaptureRecord;
  rev: number;
  /** When the key was first buffered: upload order. */
  at: number;
}

export interface Batch {
  sent: { key: string; rev: number }[];
  records: CaptureRecord[];
  bytes: number;
}

export const MAX_BATCH_RECORDS = 500;
/** The buffer never holds more than this many records, or anything first buffered longer ago than MAX_BUFFER_AGE_MS: oldest go first. */
export const MAX_BUFFER_RECORDS = 50_000;
export const MAX_BUFFER_AGE_MS = 30 * 24 * 3600_000;
export const MAX_BATCH_BYTES = 1_000_000;
const ENVELOPE_BYTES = '{"records":[]}'.length;
const enc = new TextEncoder();
export const jsonBytes = (v: unknown) => enc.encode(JSON.stringify(v)).length;

export class RecordBuffer {
  constructor(
    private db: Db,
    private now: () => number = Date.now,
    private maxRecords = MAX_BUFFER_RECORDS,
    private maxAgeMs = MAX_BUFFER_AGE_MS,
  ) {}

  /** Upserts records (merging with what is buffered). Records covered by a tombstone are dropped. */
  async add(
    records: CaptureRecord[],
    tombstones: readonly Tombstone[] = [],
    visitDomain?: (id: string) => string | undefined,
  ): Promise<{ added: number; dropped: number; evicted: number }> {
    const keep = tombstones.length ? records.filter((r) => !coveredByAny(r, tombstones, visitDomain)) : records;
    if (!keep.length) return { added: 0, dropped: records.length, evicted: 0 };
    // Merge duplicates within the call first, so each key is written once.
    const byKey = new Map<string, CaptureRecord>();
    for (const r of keep) {
      const k = mergeKey(r);
      byKey.set(k, mergeRecord(byKey.get(k), r));
    }
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    const s = t.objectStore('buffer');
    const now = this.now();
    for (const [key, rec] of byKey) {
      const g = s.get(key);
      g.onsuccess = () => {
        const ex = g.result as BufferEntry | undefined;
        const entry: BufferEntry = { key, rec: mergeRecord(ex?.rec, rec), rev: (ex?.rev ?? 0) + 1, at: ex?.at ?? now };
        s.put(entry);
      };
    }
    await txDone(t);
    const evicted = await this.enforceCaps();
    return { added: byKey.size, dropped: records.length - keep.length, evicted };
  }

  /** Drops records first buffered longer ago than the age limit, then the oldest beyond the count limit. Returns how many. */
  async enforceCaps(): Promise<number> {
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    const s = t.objectStore('buffer');
    const idx = s.index('at');
    let evicted = 0;
    const old = idx.openCursor(IDBKeyRange.upperBound(this.now() - this.maxAgeMs, true));
    old.onsuccess = () => {
      const cur = old.result;
      if (cur) {
        cur.delete();
        evicted++;
        return cur.continue();
      }
      const c = s.count();
      c.onsuccess = () => {
        let over = c.result - this.maxRecords;
        if (over <= 0) return;
        const oldest = idx.openCursor();
        oldest.onsuccess = () => {
          const cur2 = oldest.result;
          if (!cur2 || over <= 0) return;
          cur2.delete();
          evicted++;
          over--;
          cur2.continue();
        };
      };
    };
    await txDone(t);
    return evicted;
  }

  /** Oldest-first batch within the ingest limits (≤ 500 records, ≤ 1 MB body). */
  async takeBatch(maxRecords = MAX_BATCH_RECORDS, maxBytes = MAX_BATCH_BYTES): Promise<Batch> {
    const db = await this.db.get();
    const t = db.transaction('buffer');
    const idx = t.objectStore('buffer').index('at');
    const batch: Batch = { sent: [], records: [], bytes: ENVELOPE_BYTES };
    await new Promise<void>((resolve, reject) => {
      const c = idx.openCursor();
      c.onerror = () => reject(c.error);
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) return resolve();
        const e = cur.value as BufferEntry;
        const size = jsonBytes(e.rec) + (batch.records.length ? 1 : 0);
        // Always take at least one record, even an oversized one: the server answers 413 and it is dropped.
        if (batch.records.length && (batch.records.length >= maxRecords || batch.bytes + size > maxBytes)) return resolve();
        batch.records.push(e.rec);
        batch.sent.push({ key: e.key, rev: e.rev });
        batch.bytes += size;
        if (batch.records.length >= maxRecords) return resolve();
        cur.continue();
      };
    });
    await txDone(t).catch(() => {});
    return batch;
  }

  /** Deletes sent rows whose revision has not changed since they were read. */
  async ack(sent: { key: string; rev: number }[]): Promise<void> {
    if (!sent.length) return;
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    const s = t.objectStore('buffer');
    for (const { key, rev } of sent) {
      const g = s.get(key);
      g.onsuccess = () => {
        const ex = g.result as BufferEntry | undefined;
        if (ex && ex.rev === rev) s.delete(key);
      };
    }
    await txDone(t);
  }

  async count(): Promise<number> {
    const db = await this.db.get();
    return reqP(db.transaction('buffer').objectStore('buffer').count());
  }

  async all(): Promise<BufferEntry[]> {
    const db = await this.db.get();
    return (await reqP(db.transaction('buffer').objectStore('buffer').getAll())) as BufferEntry[];
  }

  /** Removes every buffered record a tombstone covers. Returns how many were removed. */
  async purge(tombstones: readonly Tombstone[], visitDomain?: (id: string) => string | undefined): Promise<number> {
    if (!tombstones.length) return 0;
    const entries = await this.all();
    const inBuffer = new Map<string, string>();
    for (const e of entries) if (e.rec.type === 'visit') inBuffer.set(e.rec.id, e.rec.domain);
    const lookup = (id: string) => inBuffer.get(id) ?? visitDomain?.(id);
    const doomed = entries.filter((e) => coveredByAny(e.rec, tombstones, lookup)).map((e) => e.key);
    if (!doomed.length) return 0;
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    for (const k of doomed) t.objectStore('buffer').delete(k);
    await txDone(t);
    return doomed.length;
  }

  async clear(): Promise<void> {
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    t.objectStore('buffer').clear();
    await txDone(t);
  }
}
