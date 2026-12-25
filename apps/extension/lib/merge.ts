// Local mirror of the server merge rules (spec/records.md "Server merge rules"), so the buffer
// holds one row per merge key and always the most complete state, whatever order sends arrive in.
import type { CaptureRecord, FocusSpanRecord, ItemRecord, VisitRecord } from '@rot-report/core';

export function mergeKey(r: CaptureRecord): string {
  switch (r.type) {
    case 'visit':
      return `visit:${r.id}`;
    case 'focus_span':
      return `focus_span:${r.id}`;
    case 'item':
      return `item:${r.visit_id}|${r.platform}|${r.platform_item_id}`;
  }
}

const maxDef = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.max(a, b);

/** Latest non-empty: prefer `latest`, fall back to `other` when latest is empty. */
const latestNonEmpty = <T>(latest: T | undefined, other: T | undefined): T | undefined =>
  latest !== undefined && latest !== null && (latest as unknown) !== '' ? latest : other;

export function mergeVisit(a: VisitRecord, b: VisitRecord): VisitRecord {
  // "Latest" = the record with the later last_heartbeat_at; ties go to the incoming one (b).
  const [older, newer] = b.last_heartbeat_at >= a.last_heartbeat_at ? [a, b] : [b, a];
  const out: VisitRecord = {
    ...older,
    ...newer,
    started_at: Math.min(a.started_at, b.started_at),
    open_ms: Math.max(a.open_ms, b.open_ms),
    engaged_ms: Math.max(a.engaged_ms, b.engaged_ms),
    max_scroll_pct: Math.max(a.max_scroll_pct, b.max_scroll_pct),
    last_heartbeat_at: Math.max(a.last_heartbeat_at, b.last_heartbeat_at),
    word_count: Math.max(a.word_count, b.word_count),
    read_state: newer.read_state,
    title: latestNonEmpty(newer.title, older.title) ?? '',
    excerpt: latestNonEmpty(newer.excerpt, older.excerpt) ?? '',
    url: latestNonEmpty(newer.url, older.url) ?? '',
    domain: latestNonEmpty(newer.domain, older.domain) ?? '',
    // First non-unknown wins: the existing row (a) was there first.
    arrival: a.arrival !== 'unknown' ? a.arrival : b.arrival,
  };
  const ended = maxDef(a.ended_at, b.ended_at);
  if (ended === undefined) delete out.ended_at;
  else out.ended_at = ended;
  const published = latestNonEmpty(newer.published_at, older.published_at);
  if (published === undefined) delete out.published_at;
  else out.published_at = published;
  const surface = latestNonEmpty(newer.surface, older.surface);
  if (surface === undefined) delete out.surface;
  else out.surface = surface;
  return out;
}

/** Latest non-`none` action, except: a stale save (no later than a known Undo) doesn't bring 'save' back, and a new
 *  Undo of the existing save puts back the action it carries (even `none`). Mirrors the server's ITEM_UPSERT. */
function itemAction(a: ItemRecord, b: ItemRecord): ItemRecord['action'] {
  const unsaved = maxDef(a.unsaved_at, b.unsaved_at) ?? -1;
  if (b.action === 'save' && b.saved_at !== undefined && b.saved_at <= unsaved) return a.action;
  if (a.action === 'save' && b.unsaved_at !== undefined && b.unsaved_at > (a.unsaved_at ?? -1) && b.unsaved_at >= (a.saved_at ?? -1)) return b.action;
  return b.action !== 'none' ? b.action : a.action;
}

export function mergeItem(a: ItemRecord, b: ItemRecord): ItemRecord {
  // Items have no "updated at"; the incoming record (b) is the latest.
  const out: ItemRecord = {
    ...a,
    ...b,
    id: a.id, // resends reuse the id made at first sighting; keep the first one we saw
    first_seen_at: Math.min(a.first_seen_at, b.first_seen_at),
    dwell_ms: Math.max(a.dwell_ms, b.dwell_ms),
    max_visible_pct: Math.max(a.max_visible_pct, b.max_visible_pct),
    action: itemAction(a, b),
  };
  // Saves and their Undo (spec/records.md "Saves and undo"): a saved_at counts only if later than the latest
  // unsaved_at; of two that count, the later is kept. The link only ever comes with a save.
  const unsaved = maxDef(a.unsaved_at, b.unsaved_at);
  const counts = (s: number | undefined) => (s !== undefined && (unsaved === undefined || s > unsaved) ? s : undefined);
  const saved = maxDef(counts(a.saved_at), counts(b.saved_at));
  if (unsaved === undefined) delete out.unsaved_at;
  else out.unsaved_at = unsaved;
  if (saved === undefined) delete out.saved_at;
  else out.saved_at = saved;
  if (saved === undefined && unsaved !== undefined) delete out.url;
  for (const f of ['author', 'text', 'media_type', 'surface'] as const) {
    const v = latestNonEmpty(b[f], a[f]);
    if (v === undefined) delete out[f];
    else out[f] = v;
  }
  // A seen item never turns back into blocked.
  const seen = a.blocked_by === undefined || b.blocked_by === undefined;
  if (seen) delete out.blocked_by;
  else out.blocked_by = b.blocked_by;
  // text_truncated describes whichever record's text we kept.
  const truncated = b.text ? b.text_truncated : a.text_truncated;
  if (truncated) out.text_truncated = true;
  else delete out.text_truncated;
  return out;
}

export function mergeRecord(existing: CaptureRecord | undefined, incoming: CaptureRecord): CaptureRecord {
  if (!existing) return incoming;
  if (existing.type === 'visit' && incoming.type === 'visit') return mergeVisit(existing, incoming);
  if (existing.type === 'item' && incoming.type === 'item') return mergeItem(existing, incoming);
  if (existing.type === 'focus_span' && incoming.type === 'focus_span') return existing as FocusSpanRecord; // duplicates ignored
  return incoming;
}

/** The time a record "happened", for day and `all` tombstones. */
export function recordTime(r: CaptureRecord): number {
  return r.type === 'item' ? r.first_seen_at : r.started_at;
}

/** YYYY-MM-DD of `ms` in an IANA zone (falls back to the runtime zone if the zone is unknown). */
export function localDay(ms: number, tz?: string): string {
  let f: Intl.DateTimeFormat;
  try {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    f = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  return f.format(new Date(ms));
}
