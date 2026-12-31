// The upload buffer: one row per merge key, merged locally (merge.ts). Rows carry a revision so
// an upload only deletes what it actually sent: a heartbeat that lands mid-upload survives. Revisions come from one
// counter that only goes up, so a row that is deleted and made again never repeats one.
//
// Two rules about text, both kept here so they hold whoever reads the buffer:
//   - Text does not wait on this device for more than a day. A row whose record was captured more than 24 hours ago
//     keeps its numbers and loses its text (`expireText`). It is applied when a row is written, when a batch is
//     handed out, and in a pass over the whole buffer, so it also holds after the browser was closed for days.
//   - The server may ask for a record again when it could not sort the text: `resend` in its answer to POST /ingest
//     (it tried and could not), or `resend_soon` (it had no room for the record in that upload). Such a row is kept
//     after the upload instead of deleted, and handed out again later (`ack`).
import type { CaptureRecord, VisitRecord } from '@rot-report/core';
import type { Db } from './idb';
import { reqP, txDone } from './idb';
import { mergeKey, mergeRecord, recordTime } from './merge';
import { coveredByAny } from './tombstones';
import type { Tombstone } from './types';

export interface BufferEntry {
  key: string;
  rec: CaptureRecord;
  /** Changes on every write of the row, and is never used twice for a key. */
  rev: number;
  /**
   * The row's place in the `at` index, which is how batches and counts find rows without reading the others.
   *   - A number: the row is waiting to upload. It is when the key was first buffered: upload order, and the age limit.
   *   - A pair `[due, firstBuffered]`: the server has the row as it is and asked for it again (`ack`). It only waits
   *     to be sent again at `due`. In the index every pair sorts after every number, in order of `due`.
   *     `due` is `resend.notBefore` after a `resend`, and a few seconds on after a `resend_soon`.
   */
  at: number | [due: number, firstBuffered: number];
  /** Set once the server has listed this record under `resend` (see `ack`). It stays with the row while the row changes. */
  resend?: {
    /** How many times an answer listed it once its time had come: the gap to the next try doubles with each. */
    listed: number;
    /** Not sent again before this time (unless the row changes: then it uploads as any row does). */
    notBefore: number;
  };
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
/** Text waits on this device for at most this long after it was captured; the rest of the record waits up to MAX_BUFFER_AGE_MS. */
export const TEXT_MAX_AGE_MS = 24 * 3600_000;
/** A record the server asked for again is sent again this long after the upload; twice as long each time it is listed again. */
export const RESEND_AFTER_MS = 5 * 60_000;
/** The gap between two tries stops growing here. */
export const RESEND_MAX_GAP_MS = 4 * 3600_000;
/** The wait before the next try of a record that has been listed `listed` times: 5, 10, 20, 40, 80, 160 minutes, then 4 hours. */
export const resendGapMs = (listed: number): number => Math.min(RESEND_MAX_GAP_MS, RESEND_AFTER_MS * 2 ** Math.max(0, listed - 1));
/**
 * A record the server had no room for (`resend_soon`) is sent again at the next sync. It is held back this long so the
 * sync run that got the answer does not take it again at once: runs are at least 30 seconds apart, so the next one finds
 * it due.
 */
export const RESEND_SOON_MS = 15_000;
/** The pass over the whole buffer for the 24-hour rule runs at most this often: it reads every row. */
export const TEXT_SWEEP_EVERY_MS = 5 * 60_000;
/** kv: when that pass last finished. Kept in storage because the service worker's memory lasts about half a minute. */
const SWEPT_KEY = 'bufferSweptAt';
/** kv: the last revision given to a row. */
const REV_KEY = 'bufferRev';
const ENVELOPE_BYTES = '{"records":[]}'.length;
const enc = new TextEncoder();
export const jsonBytes = (v: unknown) => enc.encode(JSON.stringify(v)).length;

/** Sites whose pages are posts: there a visit's title and excerpt are post text too. Subdomains count. */
const POST_SITES = ['x.com', 'twitter.com', 'instagram.com'];
const onPostSite = (host: string) => POST_SITES.some((h) => host === h || host.endsWith(`.${h}`));
/** The site of a visit: its `domain`, or the host of its address when that is empty (the server reads it the same way). */
function visitHost(rec: VisitRecord): string {
  let host = typeof rec.domain === 'string' ? rec.domain : '';
  if (!host) {
    try {
      host = new URL(rec.url).hostname;
    } catch {
      /* no usable address: no site */
    }
  }
  return host.toLowerCase().replace(/\.$/, '');
}

/**
 * The 24-hour rule for one record: captured more than TEXT_MAX_AGE_MS before `now` (an item by `first_seen_at`, a
 * visit by `started_at`), an item loses `text`, and a visit to X or Instagram loses `title` and `excerpt`. Everything
 * else stays. Returns the same object when there is nothing to take out.
 */
export function expireText(rec: CaptureRecord, now: number): CaptureRecord {
  if (now - recordTime(rec) <= TEXT_MAX_AGE_MS) return rec;
  if (rec.type === 'item') {
    if (rec.text === undefined && rec.text_truncated === undefined) return rec;
    const out = { ...rec };
    delete out.text;
    delete out.text_truncated; // it described the text
    delete out.text_stand_in; // so did this
    return out;
  }
  if (rec.type === 'visit' && onPostSite(visitHost(rec))) {
    if (!rec.title && !rec.excerpt && rec.text_truncated === undefined) return rec;
    const out = { ...rec, title: '', excerpt: '' };
    delete out.text_truncated;
    return out;
  }
  return rec;
}

/**
 * Saves are no longer recorded. A row buffered by an older build may still carry one: it goes without the save's
 * time, its Undo's time and its link, and without `save` as the action. Same object when there is nothing to take out.
 */
function withoutSave(rec: CaptureRecord): CaptureRecord {
  if (rec.type !== 'item' || (rec.saved_at === undefined && rec.unsaved_at === undefined && rec.url === undefined && rec.action !== 'save')) return rec;
  const out = { ...rec };
  delete out.saved_at;
  delete out.unsaved_at;
  delete out.url;
  if (out.action === 'save') out.action = 'none';
  return out;
}

/** What may be kept of a record at `now`. */
const keepable = (rec: CaptureRecord, now: number): CaptureRecord => expireText(withoutSave(rec), now);

/** The server has this row as it is; it is here only to be sent again. */
const onlyForResend = (e: BufferEntry): e is BufferEntry & { at: [number, number] } => Array.isArray(e.at);
/** When the row's key was first buffered. */
const firstBuffered = (e: BufferEntry): number => (Array.isArray(e.at) ? e.at[1] : e.at);

/**
 * A row as it should be at `now`: null when it should go, the same object when nothing changes. A copy kept only to be
 * sent again is there for its text, so once the record is a day old it goes; a row with something new to upload stays,
 * without its text and without the request to send it again.
 */
function rowAt(e: BufferEntry, now: number): BufferEntry | null {
  const rec = keepable(e.rec, now);
  const withRec = rec === e.rec ? e : { ...e, rec };
  if (now - recordTime(e.rec) <= TEXT_MAX_AGE_MS) return withRec;
  if (onlyForResend(e)) return null;
  if (!withRec.resend) return withRec;
  const { resend: _dropped, ...rest } = withRec;
  return rest;
}

export class RecordBuffer {
  /** When the whole buffer was last looked through for the 24-hour rule: read from storage once, then kept here. */
  private sweptAt: number | undefined;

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
    const t = db.transaction(['buffer', 'kv'], 'readwrite');
    const s = t.objectStore('buffer');
    const kv = t.objectStore('kv');
    const now = this.now();
    const last = kv.get(REV_KEY);
    last.onsuccess = () => {
      // Every write takes the next number of one counter, stored with the rows. A row that is deleted and made again
      // (forgotten and seen again, say) while an upload of the old one is in the air must not look like the row that
      // upload sent, or its answer would delete the new one. With nothing stored the counter starts at the clock,
      // far above anything it gave out before.
      let rev = typeof last.result === 'number' ? last.result : now;
      kv.put(rev + byKey.size, REV_KEY);
      for (const [key, rec] of byKey) {
        const mine = ++rev;
        const g = s.get(key);
        g.onsuccess = () => {
          const ex = g.result as BufferEntry | undefined;
          // A row that only waited to be sent again has something new now: it goes back in line, where it was.
          const entry: BufferEntry = { key, rec: keepable(mergeRecord(ex?.rec, rec), now), rev: mine, at: ex ? firstBuffered(ex) : now };
          // The request to send it again stays with the row, so its next try keeps its time.
          if (ex?.resend) entry.resend = ex.resend;
          s.put(entry);
        };
      }
    };
    await txDone(t);
    const evicted = await this.enforceCaps();
    return { added: byKey.size, dropped: records.length - keep.length, evicted };
  }

  /**
   * The 24-hour rule for every row (rowAt). Reads the whole buffer, so it runs at most once in
   * TEXT_SWEEP_EVERY_MS; in between, `add` and `takeBatch` apply the rule to the rows they touch, so no text more than
   * a day old is ever uploaded. The time of the last pass is stored with the rows, in the same transaction: a pass that
   * fails leaves it alone and is tried again, and a service worker that has just started does not repeat a pass the
   * one before it finished.
   */
  async expireOldText(): Promise<void> {
    const now = this.now();
    this.sweptAt ??= (await this.db.kvGet<number>(SWEPT_KEY)) ?? -Infinity;
    // A last pass "in the future" means the clock was set back: nothing can be told from it.
    if (this.sweptAt <= now && now - this.sweptAt < TEXT_SWEEP_EVERY_MS) return;
    const db = await this.db.get();
    const t = db.transaction(['buffer', 'kv'], 'readwrite');
    const c = t.objectStore('buffer').openCursor();
    c.onsuccess = () => {
      const cur = c.result;
      if (!cur) return void t.objectStore('kv').put(now, SWEPT_KEY);
      const e = cur.value as BufferEntry;
      const next = rowAt(e, now);
      if (!next) cur.delete();
      else if (next !== e) cur.update(next);
      cur.continue();
    };
    await txDone(t);
    this.sweptAt = now;
  }

  /**
   * Applies the 24-hour rule to text (expireOldText), then drops records first buffered longer ago than the age limit,
   * then the oldest beyond the count limit. Returns how many records were dropped for age or count.
   */
  async enforceCaps(): Promise<number> {
    await this.expireOldText();
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    const s = t.objectStore('buffer');
    const idx = s.index('at');
    let evicted = 0;
    // Numbers only: a row kept for sending again (a pair in the index) goes by the 24-hour rule instead.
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

  /**
   * Oldest-first batch within the ingest limits (≤ 500 records, ≤ 1 MB body). Rows are brought up to date on the way
   * (rowAt): nothing is handed out with text more than a day old. Rows kept for sending again come after the waiting
   * ones, and only those whose time has come: the others are not read at all.
   */
  async takeBatch(maxRecords = MAX_BATCH_RECORDS, maxBytes = MAX_BATCH_BYTES): Promise<Batch> {
    const db = await this.db.get();
    const now = this.now();
    const t = db.transaction('buffer', 'readwrite');
    const idx = t.objectStore('buffer').index('at');
    const batch: Batch = { sent: [], records: [], bytes: ENVELOPE_BYTES };
    await new Promise<void>((resolve, reject) => {
      // Every number, then the pairs that are due (BufferEntry.at).
      const c = idx.openCursor(IDBKeyRange.upperBound([now, Infinity]));
      c.onerror = () => reject(c.error);
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) return resolve();
        const stored = cur.value as BufferEntry;
        const e = rowAt(stored, now);
        if (!e) {
          cur.delete();
          return cur.continue();
        }
        const size = jsonBytes(e.rec) + (batch.records.length ? 1 : 0);
        // Always take at least one record, even an oversized one: the server answers 413 and it is dropped.
        if (batch.records.length && (batch.records.length >= maxRecords || batch.bytes + size > maxBytes)) return resolve();
        if (e !== stored) cur.update(e);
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

  /**
   * After an upload the server took: deletes sent rows whose revision has not changed since they were read.
   *
   * The server may list record ids it would like again, in one of two lists. A listed row is kept instead of deleted.
   *
   * `resend`: it tried to sort the record's text and could not, or its sorter gave no answers at all. The row is
   * handed out again 5 minutes after the upload, and after twice the gap each time an answer lists it here again
   * (resendGapMs), up to 4 hours. There is no limit on how often.
   *
   * `soon` (`resend_soon` in the answer): its sorter was working, and it did not get to this record only because the
   * upload held more than it sorts in one go. The row is handed out again at the next sync (RESEND_SOON_MS). This
   * listing counts for nothing: a gap the row already has from `resend` is neither started, moved nor doubled.
   *
   * Either way it ends when an answer no longer lists the record (the row is deleted as usual), or when the record is
   * more than a day old (its text may not be sent then, so it is deleted like any row). An id in both lists is taken
   * as `resend`. Focus spans are never kept, and ids that are not in the upload are ignored.
   *
   * A kept row that gets new data uploads at the next sync as any row does. Such an upload does not move the row's
   * next try: an answer that lists it under `resend` sets a new time only once the old one has passed.
   *
   * Without either list (an older server sends neither) this does exactly what it did before.
   */
  async ack(sent: { key: string; rev: number }[], resend: readonly string[] = [], soon: readonly string[] = []): Promise<void> {
    if (!sent.length) return;
    const again = new Set(resend);
    const againSoon = new Set(soon);
    const now = this.now();
    const db = await this.db.get();
    const t = db.transaction('buffer', 'readwrite');
    const s = t.objectStore('buffer');
    for (const { key, rev } of sent) {
      const g = s.get(key);
      g.onsuccess = () => {
        const ex = g.result as BufferEntry | undefined;
        if (!ex) return;
        const unchanged = ex.rev === rev;
        // What may still be sent again with its text: an item or a visit less than a day old.
        const mayKeep = ex.rec.type !== 'focus_span' && now - recordTime(ex.rec) <= TEXT_MAX_AGE_MS;
        if (mayKeep && again.has(ex.rec.id)) {
          // Listed before its time had come (it uploaded early because it changed): its next try stays where it was.
          const early = ex.resend && ex.resend.notBefore > now ? ex.resend : undefined;
          const listed = (ex.resend?.listed ?? 0) + 1;
          const next = early ?? { listed, notBefore: now + resendGapMs(listed) };
          // Unchanged since it was read: the server has it as it is, and it only waits for its time. Changed: it has
          // something new to upload, and stays in line for that.
          return void s.put({ ...ex, resend: next, at: unchanged ? [next.notBefore, firstBuffered(ex)] : firstBuffered(ex) } satisfies BufferEntry);
        }
        if (mayKeep && againSoon.has(ex.rec.id)) {
          // Not tried: it goes again at the next sync, and what `resend` may have set earlier is left as it is.
          // A changed row is waiting to upload anyway.
          if (unchanged) s.put({ ...ex, at: [now + RESEND_SOON_MS, firstBuffered(ex)] } satisfies BufferEntry);
          return;
        }
        if (unchanged) return void s.delete(key);
        // Changed since it was read, so it stays for that. Nothing more is asked of it: the server has sorted it, or
        // it is too old to be sent with its text again.
        if (ex.resend) {
          const { resend: _done, ...rest } = ex;
          s.put({ ...rest, at: firstBuffered(ex) } satisfies BufferEntry);
        }
      };
    }
    await txDone(t);
  }

  /** Records waiting to upload. A row kept only to be sent again has been uploaded, and is not counted. */
  async count(): Promise<number> {
    const db = await this.db.get();
    // The numbers of the index (BufferEntry.at): counted without reading a row, whatever the size of the buffer.
    return reqP(db.transaction('buffer').objectStore('buffer').index('at').count(IDBKeyRange.upperBound(Infinity)));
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
