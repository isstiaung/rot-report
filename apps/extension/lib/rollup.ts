// Local rollup for the popup: today and this week for this device. Device tokens can't read the
// server, so the service worker keeps a compact copy of what it saw (separate from the upload
// buffer, which empties on every sync). Rows older than 15 days are pruned.
import type { Arrival, CaptureRecord, ReadState } from '@rot-report/core';
import type { Db } from './idb';
import { reqP, txDone } from './idb';
import { localDay, mergeKey, recordTime } from './merge';

interface RV {
  key: string;
  day: string;
  domain: string;
  engaged_ms: number;
  open_ms: number;
  read_state: ReadState;
  arrival: Arrival;
  page_type: string;
  surface?: string;
  started_at: number;
  last: number;
}
interface RI {
  key: string;
  day: string;
  platform: string;
  author?: string;
  kind: string;
  arrival: Arrival;
  blocked: boolean;
  dwell_ms: number;
}
interface RS {
  key: string;
  day: string;
  kind: string;
  ms: number;
}

export async function rollupAdd(db: Db, records: readonly CaptureRecord[]): Promise<void> {
  if (!records.length) return;
  const conn = await db.get();
  const t = conn.transaction(['rv', 'ri', 'rs'], 'readwrite');
  const rv = t.objectStore('rv');
  const ri = t.objectStore('ri');
  const rs = t.objectStore('rs');
  for (const r of records) {
    const day = localDay(recordTime(r), r.tz);
    if (r.type === 'visit') {
      const g = rv.get(r.id);
      g.onsuccess = () => {
        const ex = g.result as RV | undefined;
        const last = Math.max(r.last_heartbeat_at, r.ended_at ?? 0);
        const newer = !ex || last >= ex.last;
        const row: RV = {
          key: r.id,
          day: ex?.day ?? day,
          domain: r.domain || ex?.domain || '',
          engaged_ms: Math.max(ex?.engaged_ms ?? 0, r.engaged_ms),
          open_ms: Math.max(ex?.open_ms ?? 0, r.open_ms),
          read_state: newer ? r.read_state : ex!.read_state,
          arrival: ex && ex.arrival !== 'unknown' ? ex.arrival : r.arrival,
          page_type: newer ? r.page_type : ex!.page_type,
          surface: r.surface ?? ex?.surface,
          started_at: Math.min(ex?.started_at ?? r.started_at, r.started_at),
          last: Math.max(ex?.last ?? 0, last),
        };
        rv.put(row);
      };
    } else if (r.type === 'item') {
      const key = mergeKey(r);
      const g = ri.get(key);
      g.onsuccess = () => {
        const ex = g.result as RI | undefined;
        const row: RI = {
          key,
          day: ex?.day ?? day,
          platform: r.platform,
          author: r.author ?? ex?.author,
          kind: r.kind,
          arrival: r.arrival,
          blocked: ex ? ex.blocked && !!r.blocked_by : !!r.blocked_by,
          dwell_ms: Math.max(ex?.dwell_ms ?? 0, r.dwell_ms),
        };
        ri.put(row);
      };
    } else {
      rs.put({ key: r.id, day, kind: r.kind, ms: Math.max(0, r.ended_at - r.started_at) } satisfies RS);
    }
  }
  await txDone(t);
}

export interface Summary {
  engagedMs: number;
  visits: number;
  topDomains: { domain: string; engagedMs: number }[];
  topAccounts: { account: string; items: number }[];
  /** Item impressions (unique per visit) by arrival; `blocked` counts Quiet Feed-hidden items separately. */
  items: { chosen: number; served: number; redirect_blocked: number; unknown: number; blocked: number; total: number };
  engagedByArrival: Record<Arrival, number>;
  reads: { read: number; partial: number; skim: number };
  /**
   * Feed visits that start more than 5 minutes after the previous feed visit on the same site ended: the server's
   * rule (apps/server computeChecks) restricted to what this device knows. The weekly count is higher: it adds
   * news-category sites (labels live on the server) and every device.
   */
  checks: number;
  mediaMs: number;
}

const CHECK_GAP_MS = 5 * 60_000;

export function summarize(visits: RV[], items: RI[], spans: RS[]): Summary {
  const s: Summary = {
    engagedMs: 0,
    visits: visits.length,
    topDomains: [],
    topAccounts: [],
    items: { chosen: 0, served: 0, redirect_blocked: 0, unknown: 0, blocked: 0, total: 0 },
    engagedByArrival: { chosen: 0, served: 0, redirect_blocked: 0, unknown: 0 },
    reads: { read: 0, partial: 0, skim: 0 },
    checks: 0,
    mediaMs: 0,
  };
  const byDomain = new Map<string, number>();
  const feedVisits = new Map<string, RV[]>();
  for (const v of visits) {
    s.engagedMs += v.engaged_ms;
    s.engagedByArrival[v.arrival] = (s.engagedByArrival[v.arrival] ?? 0) + v.engaged_ms;
    byDomain.set(v.domain, (byDomain.get(v.domain) ?? 0) + v.engaged_ms);
    if (v.read_state === 'read' || v.read_state === 'partial' || v.read_state === 'skim') s.reads[v.read_state]++;
    if (v.page_type === 'feed') {
      const l = feedVisits.get(v.domain) ?? [];
      l.push(v);
      feedVisits.set(v.domain, l);
    }
  }
  for (const list of feedVisits.values()) {
    list.sort((a, b) => a.started_at - b.started_at);
    let prevEnd = Number.NEGATIVE_INFINITY;
    for (const v of list) {
      if (v.started_at - prevEnd > CHECK_GAP_MS) s.checks++;
      prevEnd = Math.max(prevEnd, v.last);
    }
  }
  s.topDomains = [...byDomain]
    .filter(([d, ms]) => d && ms > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([domain, engagedMs]) => ({ domain, engagedMs }));
  const byAccount = new Map<string, number>();
  for (const i of items) {
    s.items.total++;
    if (i.blocked) {
      s.items.blocked++;
      continue;
    }
    s.items[i.arrival]++;
    if (i.author) byAccount.set(`${i.platform}:${i.author}`, (byAccount.get(`${i.platform}:${i.author}`) ?? 0) + 1);
  }
  s.topAccounts = [...byAccount]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([account, n]) => ({ account, items: n }));
  for (const sp of spans) if (sp.kind === 'media') s.mediaMs += sp.ms;
  return s;
}

/** Monday of the week containing `now`, as YYYY-MM-DD in the runtime's zone (D-10: Mon–Sun). */
export function weekStartDay(now: number): string {
  const d = new Date(now);
  const dow = (d.getDay() + 6) % 7;
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow, 12);
  return localDay(monday.getTime());
}

async function rowsBetween<T>(db: Db, store: string, from: string, to: string): Promise<T[]> {
  const conn = await db.get();
  return (await reqP(conn.transaction(store).objectStore(store).index('day').getAll(IDBKeyRange.bound(from, to)))) as T[];
}

export async function localSummaries(db: Db, now = Date.now()): Promise<{ today: Summary; week: Summary; todayDay: string; weekStart: string }> {
  const today = localDay(now);
  const weekStart = weekStartDay(now);
  const [v, i, s] = await Promise.all([
    rowsBetween<RV>(db, 'rv', weekStart, today),
    rowsBetween<RI>(db, 'ri', weekStart, today),
    rowsBetween<RS>(db, 'rs', weekStart, today),
  ]);
  const isToday = (r: { day: string }) => r.day === today;
  return {
    today: summarize(v.filter(isToday), i.filter(isToday), s.filter(isToday)),
    week: summarize(v, i, s),
    todayDay: today,
    weekStart,
  };
}

/** Visit id → domain, for domain tombstones on items whose visit already left the buffer. */
export async function visitDomains(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const conn = await db.get();
  const store = conn.transaction('rv').objectStore('rv');
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      const r = (await reqP(store.get(id))) as RV | undefined;
      if (r) out.set(id, r.domain);
    }),
  );
  return out;
}

export async function rollupPrune(db: Db, now = Date.now(), keepDays = 15): Promise<void> {
  const cutoff = localDay(now - keepDays * 86_400_000);
  const conn = await db.get();
  const t = conn.transaction(['rv', 'ri', 'rs'], 'readwrite');
  for (const name of ['rv', 'ri', 'rs']) {
    const req = t.objectStore(name).index('day').openCursor(IDBKeyRange.upperBound(cutoff, true));
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      c.delete();
      c.continue();
    };
  }
  await txDone(t);
}

/** Applies tombstones to the rollup too, so the popup forgets what the user deleted. */
export async function rollupForget(db: Db, match: (row: { kind: 'visit' | 'item' | 'span'; key: string; day: string; domain?: string; account?: string }) => boolean): Promise<void> {
  const conn = await db.get();
  const t = conn.transaction(['rv', 'ri', 'rs'], 'readwrite');
  const sweep = (name: string, toRow: (v: any) => Parameters<typeof match>[0]) => {
    const req = t.objectStore(name).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if (match(toRow(c.value))) c.delete();
      c.continue();
    };
  };
  sweep('rv', (v: RV) => ({ kind: 'visit', key: v.key, day: v.day, domain: v.domain }));
  sweep('ri', (v: RI) => ({ kind: 'item', key: v.key, day: v.day, account: v.author ? `${v.platform}:${v.author}` : undefined }));
  sweep('rs', (v: RS) => ({ kind: 'span', key: v.key, day: v.day }));
  await txDone(t);
}
