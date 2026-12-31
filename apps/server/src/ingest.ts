import { budgetState, describeItem, recordSortRun, siteCategory, sortLabelStatements, type SortWrite } from './ai';
import type { Env } from './env';
import { type LabelRow, getLabels } from './labels';
import {
  MAX_CAPS,
  NON_SOURCE_PLATFORMS,
  PLATFORM_HOSTS,
  type Settings,
  type Tombstone,
  domainMatches,
  isNoTextHost,
  isUserExcluded,
  itemSendable,
  listTombstones,
  loadSettings,
  textPolicyFor,
} from './settings';
export { domainMatches } from './settings';
import { type SortTarget, sortTargets, sorterStatus } from './sort';
import { isValidTz, localDay } from './time';
import { batchAll, chunk, placeholders } from './util';

export const SUPPORTED_SCHEMA_VERSION = 1;
export const MAX_INGEST_BYTES = 1_000_000;
export const MAX_INGEST_RECORDS = 500;
const SKEW_TOLERANCE_MS = 2 * 60_000;
const FUTURE_LIMIT_MS = 7 * 86_400_000;
const MIN_TIMESTAMP = Date.UTC(2020, 0, 1);

const SOURCES = ['extension', 'quietfeed-android'] as const;
const PAGE_TYPES = ['article', 'feed', 'reference', 'video', 'search', 'other'] as const;
const READ_STATES = ['skim', 'partial', 'read', 'n/a'] as const;
const ARRIVALS = ['chosen', 'served', 'redirect_blocked', 'unknown'] as const;
const FEED_MODES = ['normal', 'paged'] as const;
const ACTIONS = ['none', 'open', 'like', 'save', 'skip', 'reply'] as const;
const FOCUS_KINDS = ['focused', 'media', 'idle'] as const;
/** spec/kinds.md */
export const ITEM_KINDS = [
  'post', 'reply', 'quote', 'repost', 'suggested_post', 'suggested_account', 'ad', 'reel', 'story', 'video', 'link',
  'job', 'comment', 'other',
] as const;

interface Common {
  id: string;
  schema_version: number;
  collector_version: string;
  device_id: string;
  tz: string;
  utc_offset_min: number;
}

export interface Visit extends Common {
  type: 'visit';
  source: (typeof SOURCES)[number];
  url: string;
  domain: string;
  title: string;
  excerpt: string;
  word_count: number;
  published_at: string | null;
  published_ms: number | null;
  page_type: (typeof PAGE_TYPES)[number];
  arrival: (typeof ARRIVALS)[number];
  surface: string | null;
  started_at: number;
  last_heartbeat_at: number;
  ended_at: number | null;
  open_ms: number;
  engaged_ms: number;
  max_scroll_pct: number;
  read_state: (typeof READ_STATES)[number];
  blocker_active: boolean;
  feed_mode: (typeof FEED_MODES)[number];
  text_truncated: boolean;
}

export interface Item extends Common {
  type: 'item';
  visit_id: string;
  platform: string;
  platform_item_id: string;
  kind: string;
  surface: string | null;
  author: string | null;
  text: string | null;
  media_type: string | null;
  first_seen_at: number;
  dwell_ms: number;
  max_visible_pct: number;
  action: (typeof ACTIONS)[number];
  arrival: (typeof ARRIVALS)[number];
  blocked_by: string | null;
  text_truncated: boolean;
  /** The text is a stand-in for the post's own words (an image description). */
  text_stand_in: boolean;
}

export interface FocusSpan extends Common {
  type: 'focus_span';
  visit_id: string | null;
  started_at: number;
  ended_at: number;
  kind: (typeof FOCUS_KINDS)[number];
}

export type Valid = Visit | Item | FocusSpan;
export type Validation = { ok: true; record: Valid } | { ok: false; id: string; reason: string };

class Invalid extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function reqStr(r: Record<string, unknown>, k: string, max: number, pattern?: RegExp): string {
  const v = r[k];
  if (typeof v !== 'string' || !v || v.length > max || (pattern && !pattern.test(v))) throw new Invalid(`invalid_${k}`);
  return v;
}
function optStr(r: Record<string, unknown>, k: string, max: number): string | null {
  const v = r[k];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > max) throw new Invalid(`invalid_${k}`);
  return v;
}
function text(r: Record<string, unknown>, k: string, cap: number): string {
  const v = r[k];
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Invalid(`invalid_${k}`);
  if (v.length > cap) throw new Invalid(`text_over_cap:${k}`);
  return v;
}
function n(r: Record<string, unknown>, k: string, lo: number, hi: number, optional = false): number {
  const v = r[k];
  if (optional && (v === undefined || v === null)) return NaN;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Invalid(`invalid_${k}`);
  return v;
}
function oneOf<T extends readonly string[]>(r: Record<string, unknown>, k: string, values: T, dflt?: T[number]): T[number] {
  const v = r[k];
  if ((v === undefined || v === null) && dflt !== undefined) return dflt;
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) throw new Invalid(`unknown_${k}`);
  return v as T[number];
}
function bool(r: Record<string, unknown>, k: string): boolean {
  const v = r[k];
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw new Invalid(`invalid_${k}`);
  return v;
}

const ID = /^[0-9A-Za-z_-]{1,64}$/;
const BIG = Number.MAX_SAFE_INTEGER;

function timestamp(r: Record<string, unknown>, k: string, now: number, skew: number, optional = false): number | null {
  const v = n(r, k, 0, BIG, optional);
  if (Number.isNaN(v)) return null;
  const t = Math.round(v + skew);
  if (t < MIN_TIMESTAMP) throw new Invalid(`invalid_${k}`);
  if (t > now + FUTURE_LIMIT_MS) throw new Invalid('timestamp_in_future');
  return t;
}

/**
 * Validates one capture record (spec/records.md § Validation). `skew` (ms) is added to every timestamp when the device
 * clock was off by more than 2 minutes.
 */
export function validateRecord(raw: unknown, now: number, skew = 0): Validation {
  const id = isObj(raw) && typeof raw.id === 'string' ? raw.id.slice(0, 64) : '';
  try {
    if (!isObj(raw)) throw new Invalid('not_an_object');
    const r = raw;
    const type = r.type;
    if (type !== 'visit' && type !== 'item' && type !== 'focus_span') throw new Invalid('unknown_type');
    const schema_version = n(r, 'schema_version', 1, BIG);
    if (!Number.isInteger(schema_version)) throw new Invalid('invalid_schema_version');
    if (schema_version > SUPPORTED_SCHEMA_VERSION) throw new Invalid('unsupported_schema_version');
    const common: Common = {
      id: reqStr(r, 'id', 64, ID),
      schema_version,
      collector_version: reqStr(r, 'collector_version', 40),
      device_id: reqStr(r, 'device_id', 64, ID),
      tz: '',
      utc_offset_min: Math.round(n(r, 'utc_offset_min', -24 * 60, 24 * 60)),
    };
    // Some devices report a zone the runtime doesn't know (Chrome on some Android builds says "Etc/Unknown"). Keep the
    // record: use the fixed zone for its offset when that is a whole hour, else UTC.
    if (typeof r.tz === 'string' && isValidTz(r.tz)) common.tz = r.tz;
    else if (typeof r.tz === 'string' && r.tz.length <= 64) common.tz = zoneForOffset(common.utc_offset_min);
    else throw new Invalid('invalid_tz');

    if (type === 'visit') {
      const url = reqStr(r, 'url', 4096);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Invalid('invalid_url');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Invalid('invalid_url');
      const domainRaw = typeof r.domain === 'string' && r.domain ? r.domain : parsed.hostname;
      if (domainRaw.length > 253) throw new Invalid('invalid_domain');
      const published_at = optStr(r, 'published_at', 64);
      const pubMs = published_at ? Date.parse(published_at) : NaN;
      const started_at = timestamp(r, 'started_at', now, skew)!;
      const last_heartbeat_at = timestamp(r, 'last_heartbeat_at', now, skew)!;
      const ended_at = timestamp(r, 'ended_at', now, skew, true);
      const v: Visit = {
        ...common,
        type,
        source: oneOf(r, 'source', SOURCES),
        url,
        domain: domainRaw.toLowerCase().replace(/^www\./, ''),
        title: text(r, 'title', MAX_CAPS.title),
        excerpt: text(r, 'excerpt', MAX_CAPS.excerpt),
        word_count: Math.round(n(r, 'word_count', 0, 10_000_000)),
        published_at,
        published_ms: Number.isFinite(pubMs) ? pubMs : null,
        page_type: oneOf(r, 'page_type', PAGE_TYPES),
        arrival: oneOf(r, 'arrival', ARRIVALS),
        surface: optStr(r, 'surface', 100),
        started_at,
        last_heartbeat_at: Math.max(last_heartbeat_at, started_at),
        ended_at,
        open_ms: Math.round(n(r, 'open_ms', 0, BIG)),
        engaged_ms: Math.round(n(r, 'engaged_ms', 0, BIG)),
        max_scroll_pct: n(r, 'max_scroll_pct', 0, 100),
        read_state: oneOf(r, 'read_state', READ_STATES),
        blocker_active: bool(r, 'blocker_active'),
        feed_mode: oneOf(r, 'feed_mode', FEED_MODES, 'normal'),
        text_truncated: bool(r, 'text_truncated'),
      };
      if (v.engaged_ms > 31 * 86_400_000 || v.open_ms > 31 * 86_400_000) throw new Invalid('invalid_duration');
      return { ok: true, record: v };
    }

    if (type === 'item') {
      const blocked_by = optStr(r, 'blocked_by', 100);
      const itemText = text(r, 'text', MAX_CAPS.item_text);
      const it: Item = {
        ...common,
        type,
        visit_id: reqStr(r, 'visit_id', 64, ID),
        platform: reqStr(r, 'platform', 40, /^[a-z0-9_]+$/),
        platform_item_id: reqStr(r, 'platform_item_id', 200),
        kind: oneOf(r, 'kind', ITEM_KINDS),
        surface: optStr(r, 'surface', 100),
        author: optStr(r, 'author', 200),
        // D-2: blocked items never carry text, whatever the device sent.
        text: blocked_by ? null : itemText || null,
        media_type: optStr(r, 'media_type', 40),
        first_seen_at: timestamp(r, 'first_seen_at', now, skew)!,
        dwell_ms: blocked_by ? 0 : Math.round(n(r, 'dwell_ms', 0, 31 * 86_400_000)),
        max_visible_pct: n(r, 'max_visible_pct', 0, 100),
        action: oneOf(r, 'action', ACTIONS, 'none'),
        arrival: oneOf(r, 'arrival', ARRIVALS),
        blocked_by,
        text_truncated: bool(r, 'text_truncated'),
        text_stand_in: bool(r, 'text_stand_in'),
      };
      // Bookmarks are gone. Older collectors still send a save (action "save", saved_at, unsaved_at, url): the record
      // is taken as an ordinary sighting and those fields are not read.
      if (it.action === 'save') it.action = 'none';
      return { ok: true, record: it };
    }

    const started_at = timestamp(r, 'started_at', now, skew)!;
    const ended_at = timestamp(r, 'ended_at', now, skew)!;
    if (ended_at < started_at) throw new Invalid('ended_before_started');
    if (ended_at - started_at > 7 * 86_400_000) throw new Invalid('invalid_duration');
    const fs: FocusSpan = {
      ...common,
      type,
      visit_id: r.visit_id === undefined || r.visit_id === null ? null : reqStr(r, 'visit_id', 64, ID),
      started_at,
      ended_at,
      kind: oneOf(r, 'kind', FOCUS_KINDS),
    };
    return { ok: true, record: fs };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, id, reason: e.message };
    throw e;
  }
}

// ------------------------------------------------------------------------------------------- tombstones

function recordTime(r: Valid): number {
  return r.type === 'item' ? r.first_seen_at : r.started_at;
}

/** Does a tombstone cover this record? Tombstones cover data captured at or before their time. */
export function coveredBy(r: Valid, t: Tombstone, visitDomain?: string): boolean {
  // spec/records.md: visit (id) tombstones always match; the others cover data captured at or before `at`.
  if (t.target_type === 'visit') return r.type === 'visit' ? r.id === t.target : r.visit_id === t.target;
  const time = recordTime(r);
  if (time > t.at) return false;
  switch (t.target_type) {
    case 'all':
      return true;
    case 'domain': {
      const d = r.type === 'visit' ? r.domain : visitDomain;
      return !!d && domainMatches(d, t.target);
    }
    case 'account':
      return r.type === 'item' && !!r.author && `${r.platform}:${r.author}`.toLowerCase() === t.target.toLowerCase();
    case 'day':
      return localDay(time, r.tz) === t.target;
  }
}

// ------------------------------------------------------------------------------------------- upsert

const VISIT_UPSERT = `INSERT INTO visit (id, device_id, token_id, source, url, domain, title, excerpt, word_count, published_at,
  published_ms, page_type, arrival, surface, started_at, last_heartbeat_at, ended_at, open_ms, engaged_ms, max_scroll_pct,
  read_state, blocker_active, feed_mode, text_truncated, tz, utc_offset_min, local_day, schema_version, collector_version,
  received_at, updated_at)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(id) DO UPDATE SET
  open_ms = max(visit.open_ms, excluded.open_ms),
  engaged_ms = max(visit.engaged_ms, excluded.engaged_ms),
  max_scroll_pct = max(visit.max_scroll_pct, excluded.max_scroll_pct),
  word_count = max(visit.word_count, excluded.word_count),
  ended_at = CASE WHEN excluded.ended_at IS NULL THEN visit.ended_at WHEN visit.ended_at IS NULL THEN excluded.ended_at
                  ELSE max(visit.ended_at, excluded.ended_at) END,
  read_state = CASE WHEN excluded.last_heartbeat_at >= visit.last_heartbeat_at THEN excluded.read_state ELSE visit.read_state END,
  title = CASE WHEN excluded.title <> '' AND (excluded.last_heartbeat_at >= visit.last_heartbeat_at OR visit.title = '')
               THEN excluded.title ELSE visit.title END,
  excerpt = CASE WHEN excluded.excerpt <> '' AND (excluded.last_heartbeat_at >= visit.last_heartbeat_at OR visit.excerpt = '')
                 THEN excluded.excerpt ELSE visit.excerpt END,
  published_at = CASE WHEN excluded.published_at IS NOT NULL AND (excluded.last_heartbeat_at >= visit.last_heartbeat_at OR visit.published_at IS NULL)
                      THEN excluded.published_at ELSE visit.published_at END,
  published_ms = CASE WHEN excluded.published_at IS NOT NULL AND (excluded.last_heartbeat_at >= visit.last_heartbeat_at OR visit.published_at IS NULL)
                      THEN excluded.published_ms ELSE visit.published_ms END,
  surface = CASE WHEN excluded.surface IS NOT NULL AND (excluded.last_heartbeat_at >= visit.last_heartbeat_at OR visit.surface IS NULL)
                 THEN excluded.surface ELSE visit.surface END,
  page_type = CASE WHEN excluded.last_heartbeat_at >= visit.last_heartbeat_at THEN excluded.page_type ELSE visit.page_type END,
  feed_mode = CASE WHEN excluded.last_heartbeat_at >= visit.last_heartbeat_at THEN excluded.feed_mode ELSE visit.feed_mode END,
  arrival = CASE WHEN visit.arrival = 'unknown' THEN excluded.arrival ELSE visit.arrival END,
  blocker_active = max(visit.blocker_active, excluded.blocker_active),
  text_truncated = max(visit.text_truncated, excluded.text_truncated),
  collector_version = CASE WHEN excluded.last_heartbeat_at >= visit.last_heartbeat_at THEN excluded.collector_version ELSE visit.collector_version END,
  last_heartbeat_at = max(visit.last_heartbeat_at, excluded.last_heartbeat_at),
  updated_at = excluded.updated_at`;

// The words of a post are never written: `text` is not a column this statement touches (rows from earlier versions
// keep theirs until the owner deletes it). has_text only says whether words arrived, and
// text_stand_in whether they were only a stand-in such as an image description: both are for the layout-change check.
const ITEM_UPSERT = `INSERT INTO item (id, visit_id, platform, platform_item_id, kind, surface, author, media_type,
  first_seen_at, dwell_ms, max_visible_pct, action, arrival, blocked_by, text_truncated, device_id, tz, utc_offset_min,
  local_day, collector_version, received_at, updated_at, has_text, text_stand_in)
VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(visit_id, platform, platform_item_id) DO UPDATE SET
  dwell_ms = max(item.dwell_ms, excluded.dwell_ms),
  max_visible_pct = max(item.max_visible_pct, excluded.max_visible_pct),
  local_day = CASE WHEN excluded.first_seen_at < item.first_seen_at THEN excluded.local_day ELSE item.local_day END,
  first_seen_at = min(item.first_seen_at, excluded.first_seen_at),
  action = CASE WHEN excluded.action <> 'none' THEN excluded.action ELSE item.action END,
  author = CASE WHEN coalesce(excluded.author, '') <> '' THEN excluded.author ELSE item.author END,
  media_type = CASE WHEN coalesce(excluded.media_type, '') <> '' THEN excluded.media_type ELSE item.media_type END,
  kind = excluded.kind,
  surface = coalesce(excluded.surface, item.surface),
  arrival = CASE WHEN item.arrival = 'unknown' THEN excluded.arrival ELSE item.arrival END,
  blocked_by = CASE WHEN item.blocked_by IS NULL OR excluded.blocked_by IS NULL THEN NULL ELSE excluded.blocked_by END,
  text_truncated = max(item.text_truncated, excluded.text_truncated),
  has_text = max(item.has_text, excluded.has_text),
  -- A stand-in only while no sighting brought the post's own words.
  text_stand_in = CASE WHEN excluded.has_text = 0 THEN item.text_stand_in WHEN item.has_text = 0 THEN excluded.text_stand_in
    ELSE min(item.text_stand_in, excluded.text_stand_in) END,
  updated_at = excluded.updated_at`;

const SPAN_INSERT = `INSERT OR IGNORE INTO focus_span (id, device_id, visit_id, started_at, ended_at, kind, tz, utc_offset_min,
  local_day, collector_version, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`;

/** PRD §6.3 on the merged values (PRD §11.2: read_state is recomputed on the server). */
export function readStateSql(s: Settings, ids: string[]): { sql: string; binds: unknown[] } {
  const t = s.thresholds;
  return {
    sql: `UPDATE visit SET read_state = CASE
      WHEN page_type <> 'article' OR word_count <= ? THEN 'n/a'
      WHEN engaged_ms >= ? * (word_count * 60000.0 / ?) AND max_scroll_pct >= ? THEN 'read'
      WHEN engaged_ms >= ? * (word_count * 60000.0 / ?) OR max_scroll_pct >= ? THEN 'partial'
      ELSE 'skim' END
      WHERE id IN (${placeholders(ids.length)})`,
    binds: [t.min_words, t.read_time_frac, t.wpm, t.read_scroll_pct, t.partial_time_frac, t.wpm, t.partial_scroll_pct, ...ids],
  };
}

export interface IngestResult {
  accepted: number;
  rejected: { id: string; reason: string }[];
  /**
   * Ids of records whose words could not be sorted this time (the sorter was down or busy). A device that still holds
   * them sends the same records again later; an older collector ignores this and those posts stay unsorted.
   */
  resend?: string[];
  /**
   * Ids of posts that were not tried this time, only because the upload held more than is sorted in one go while the
   * sorter was working. A device sends them again at its next upload, without waiting longer each time.
   */
  resend_soon?: string[];
}

export function zoneForOffset(offsetMin: number): string {
  if (offsetMin === 0 || offsetMin % 60 !== 0 || Math.abs(offsetMin) > 14 * 60) return 'UTC';
  const h = offsetMin / 60;
  return `Etc/GMT${h > 0 ? '-' : '+'}${Math.abs(h)}`; // Etc/GMT signs are inverted: Etc/GMT-5 is UTC+5.
}

/** Validates, drops tombstoned records, and upserts the rest (spec/records.md merge rules). */
export async function ingestRecords(
  env: Env,
  rawRecords: unknown[],
  opts: { tokenId: string | null; deviceTime?: number | null; now?: number }
): Promise<IngestResult> {
  const now = opts.now ?? Date.now();
  const settings = await loadSettings(env.DB);
  const skew =
    opts.deviceTime && Number.isFinite(opts.deviceTime) && Math.abs(now - opts.deviceTime) > SKEW_TOLERANCE_MS
      ? now - opts.deviceTime
      : 0;

  const rejected: IngestResult['rejected'] = [];
  const valid: Valid[] = [];
  for (const raw of rawRecords) {
    const v = validateRecord(raw, now, skew);
    if (v.ok) valid.push(v.record);
    else rejected.push({ id: v.id, reason: v.reason });
  }

  // Every record's domain: its visit's (from this batch, else stored); a feed item whose visit the server has never
  // seen falls back to its platform's host. Spans without a known visit have no domain.
  const knownDomains = new Map<string, string>();
  for (const r of valid) if (r.type === 'visit') knownDomains.set(r.id, r.domain);
  const lookup = [...new Set(valid.map((r) => (r.type === 'visit' ? null : r.visit_id)).filter((x): x is string => !!x && !knownDomains.has(x)))];
  for (const ids of chunk(lookup, 90)) {
    const d = await env.DB.prepare(`SELECT id, domain FROM visit WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all<{ id: string; domain: string }>();
    for (const row of d.results) knownDomains.set(row.id, row.domain);
  }
  const domainOf = (r: Valid): string | undefined =>
    r.type === 'visit' ? r.domain : (r.visit_id ? knownDomains.get(r.visit_id) : undefined) ?? (r.type === 'item' ? PLATFORM_HOSTS[r.platform] : undefined);

  // Server-side privacy floor, for devices with stale settings and other collectors: the user's exclusions apply to
  // visits and to their items and spans; text policy (same rule as core) to titles, excerpts, item text and authors.
  const kept: Valid[] = [];
  for (const r of valid) {
    const dom = domainOf(r);
    if (dom && isUserExcluded(settings, dom)) {
      rejected.push({ id: r.id, reason: 'excluded' });
      continue;
    }
    if (r.type === 'visit') {
      const p = textPolicyFor(settings, r.domain, { adapter: !!r.surface, article: r.page_type === 'article' });
      if (p === 'none') {
        r.title = '';
        r.excerpt = '';
      } else if (p === 'title_only') r.excerpt = '';
    } else if (r.type === 'item' && dom) {
      const p = textPolicyFor(settings, dom, { adapter: true });
      if (p === 'none') {
        r.text = null;
        r.author = null;
      } else if (p === 'title_only') r.text = null;
    }
    kept.push(r);
  }

  // Tombstones win.
  const tombstones = await listTombstones(env.DB);
  const visitIds = [...new Set(kept.map((r) => (r.type === 'visit' ? r.id : r.visit_id)).filter((x): x is string => !!x))];
  const forgotten = new Set<string>();
  for (const ids of chunk(visitIds, 90)) {
    const f = await env.DB.prepare(`SELECT id FROM forgotten_visit WHERE id IN (${placeholders(ids.length)})`).bind(...ids).all<{ id: string }>();
    for (const row of f.results) forgotten.add(row.id);
  }

  const toStore: Valid[] = [];
  const newlyForgotten: string[] = [];
  for (const r of kept) {
    const vid = r.type === 'visit' ? r.id : r.visit_id;
    const dom = domainOf(r);
    if ((vid && forgotten.has(vid)) || tombstones.some((t) => coveredBy(r, t, dom))) {
      rejected.push({ id: r.id, reason: 'deleted' });
      if (r.type === 'visit' && !forgotten.has(r.id)) {
        forgotten.add(r.id);
        newlyForgotten.push(r.id);
      }
      continue;
    }
    toStore.push(r);
  }
  // Items and spans of a visit dropped in this same batch.
  const finalRecords = toStore.filter((r) => {
    if (r.type !== 'visit' && r.visit_id && forgotten.has(r.visit_id)) {
      rejected.push({ id: r.id, reason: 'deleted' });
      return false;
    }
    return true;
  });

  const stmts: D1PreparedStatement[] = [];
  const db = env.DB;
  for (const id of newlyForgotten) stmts.push(db.prepare('INSERT OR IGNORE INTO forgotten_visit (id, at) VALUES (?, ?)').bind(id, now));
  // Visits first so items can find their visit's domain later.
  const ordered = [...finalRecords].sort((a, b) => (a.type === 'visit' ? 0 : 1) - (b.type === 'visit' ? 0 : 1));
  for (const r of ordered) {
    if (r.type === 'visit') {
      // Pages on X and Instagram: the title often holds a post's words, so it is neither stored nor sorted.
      const keepText = !isNoTextHost(r.domain);
      stmts.push(
        db.prepare(VISIT_UPSERT).bind(
          r.id, r.device_id, opts.tokenId, r.source, r.url, r.domain, keepText ? r.title : '', keepText ? r.excerpt : '', r.word_count, r.published_at,
          r.published_ms, r.page_type, r.arrival, r.surface, r.started_at, r.last_heartbeat_at, r.ended_at, r.open_ms,
          r.engaged_ms, r.max_scroll_pct, r.read_state, r.blocker_active ? 1 : 0, r.feed_mode, r.text_truncated ? 1 : 0,
          r.tz, r.utc_offset_min, localDay(r.started_at, r.tz), r.schema_version, r.collector_version, now, now
        )
      );
    } else if (r.type === 'item') {
      stmts.push(
        db.prepare(ITEM_UPSERT).bind(
          r.id, r.visit_id, r.platform, r.platform_item_id, r.kind, r.surface, r.author, r.media_type,
          r.first_seen_at, r.dwell_ms, r.max_visible_pct, r.action, r.arrival, r.blocked_by, r.text_truncated ? 1 : 0,
          r.device_id, r.tz, r.utc_offset_min, localDay(r.first_seen_at, r.tz), r.collector_version, now, now,
          r.text ? 1 : 0, r.text && r.text_stand_in ? 1 : 0
        )
      );
    } else {
      stmts.push(
        db.prepare(SPAN_INSERT).bind(
          r.id, r.device_id, r.visit_id, r.started_at, r.ended_at, r.kind, r.tz, r.utc_offset_min,
          localDay(r.started_at, r.tz), r.collector_version, now
        )
      );
    }
  }
  const storedVisitIds = [...new Set(ordered.filter((r) => r.type === 'visit').map((r) => r.id))];
  for (const ids of chunk(storedVisitIds, 80)) {
    const { sql, binds } = readStateSql(settings, ids);
    stmts.push(db.prepare(sql).bind(...binds));
  }

  // Devices: last sync and collector version for the health page.
  const devices = new Map<string, { source: string | null; version: string; tz: string }>();
  for (const r of ordered) {
    const prev = devices.get(r.device_id);
    devices.set(r.device_id, {
      source: r.type === 'visit' ? r.source : prev?.source ?? null,
      version: r.collector_version,
      tz: r.tz,
    });
  }
  for (const [deviceId, d] of devices) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO device (device_id, token_id, source, collector_version, tz, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(device_id) DO UPDATE SET token_id = coalesce(excluded.token_id, device.token_id),
             source = coalesce(excluded.source, device.source), collector_version = excluded.collector_version,
             tz = excluded.tz, last_seen_at = excluded.last_seen_at`
        )
        .bind(deviceId, opts.tokenId, d.source, d.version, d.tz, now, now)
    );
  }

  // Ingest errors (reasons and counts only; never record content).
  const reasons = new Map<string, number>();
  for (const r of rejected) if (r.reason !== 'deleted') reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) {
    stmts.push(db.prepare('INSERT INTO ingest_error (at, token_id, reason, count) VALUES (?, ?, ?, ?)').bind(now, opts.tokenId, reason, count));
  }

  // Late data (a phone that was offline, a backfill): settled daily aggregates and stored weeks are snapshots, so
  // drop the ones these records fall into. Missing days are recomputed on read; a stale week (computed_at = 0) is
  // recomputed and re-stored on its next view, keeping its narrative and email state.
  const oldest = Math.min(...finalRecords.map(recordTime));
  if (Number.isFinite(oldest) && oldest < now - LATE_DATA_MS) {
    const fromDay = new Date(oldest - 86_400_000).toISOString().slice(0, 10); // a day early covers every tz
    const fromWeek = new Date(oldest - 8 * 86_400_000).toISOString().slice(0, 10); // the week holding it starts ≤ 7 d earlier
    stmts.push(db.prepare('DELETE FROM aggregate_daily WHERE day >= ?').bind(fromDay));
    stmts.push(db.prepare('UPDATE weekly_summary SET computed_at = 0 WHERE week_start >= ?').bind(fromWeek));
  }

  await batchAll(db, stmts);

  // The records are safe; now their words are sorted. A failure here never fails the upload.
  let again: Unsorted = { resend: [], soon: [] };
  try {
    again = await sortArrivals(env, settings, finalRecords, domainOf, now);
  } catch {
    // Something broke before the answers were stored (the database, most likely). The device deletes a post's words
    // once an upload is accepted without asking for them again, so every post that had words is asked for again.
    if (settings.ai.enabled && sorterStatus(env, settings).ready) {
      const ids = new Map<string, string>();
      for (const r of finalRecords) if (r.type === 'item' && r.text && !r.blocked_by) ids.set(`${r.platform}:${r.platform_item_id}`, r.id);
      again = { resend: [...ids.values()], soon: [] };
    }
  }
  return { accepted: finalRecords.length, rejected, ...(again.resend.length ? { resend: again.resend } : {}), ...(again.soon.length ? { resend_soon: again.soon } : {}) };
}

/** The most posts one upload sorts, and how long it may take: the rest are asked for again. */
const SORT_PER_UPLOAD = 120;
// A browser's background worker can be stopped when an answer takes longer than about 30 seconds: stay well under.
const SORT_BUDGET_MS = 15_000;

/**
 * Sorts the posts of one upload into a category and topics, from the words the device just sent, and writes only the
 * result (the label table). Returns the ids of records to send again because nobody could sort them now.
 * Pages are not sorted here: an ordinary website's title is stored, so the 15-minute job sorts it from there
 * (sortStored), and pages on X and Instagram are never sorted by their title at all.
 */
interface Unsorted {
  /** Tried and not sorted, or the sorter answered nothing at all: the device waits longer each time. */
  resend: string[];
  /** Not tried only because of the cap, with the sorter working: the device sends them at its next upload. */
  soon: string[];
}
const NONE: Unsorted = { resend: [], soon: [] };

async function sortArrivals(env: Env, settings: Settings, records: Valid[], domainOf: (r: Valid) => string | undefined, now: number): Promise<Unsorted> {
  if (!settings.ai.enabled) return NONE;
  const db = env.DB;
  interface Candidate {
    target: SortTarget;
    ids: string[];
    domain: string | null;
  }
  const found = new Map<string, Candidate>();
  for (const r of records) {
    if (r.type !== 'item' || !r.text || r.blocked_by) continue;
    const key = `${r.platform}:${r.platform_item_id}`;
    const target: SortTarget = { key, kind: 'item', description: describeItem(settings, { ...r, text: r.text }) };
    const c = found.get(key);
    if (c) (c.target = target), c.ids.push(r.id);
    else found.set(key, { target, ids: [r.id], domain: domainOf(r) ?? null });
  }
  if (!found.size) return NONE;

  // Already sorted, set by the user, or left out? Then these words are not needed again. A post that was given up on
  // because the sorter was down gets another go now that its words are here again.
  const retry = (row: LabelRow) => row.state === 'pending' || (row.state === 'failed' && row.state_reason === 'sorter_down');
  for (const [k, row] of await getLabels(db, 'item', [...found.keys()])) if (!retry(row)) found.delete(k);
  if (!found.size) return NONE;

  // The same switches as everywhere: sites the user excluded, text policy, and categories switched off. A site seen
  // for the first time has no label yet, so its rule is read directly: a switched-off category holds from the first post.
  const domainLabels = await getLabels(db, 'domain', [...new Set([...found.values()].map((c) => c.domain).filter((d): d is string => !!d))]);
  for (const [k, c] of found) if (itemSendable(settings, c.domain, siteCategory(settings, c.domain, c.domain ? domainLabels.get(c.domain)?.category : null))) found.delete(k);
  if (!found.size) return NONE;

  // No sorter set up, or the month's budget is spent: nothing to wait for, so nothing is asked for again.
  if (!sorterStatus(env, settings).ready) return NONE;
  const budget = await budgetState(db, settings, now);
  if (budget.reached || budget.remaining <= 0) return NONE;

  const all = [...found.values()];
  const run = await sortTargets(env, settings, all.slice(0, SORT_PER_UPLOAD).map((c) => c.target), Date.now() + SORT_BUDGET_MS);
  // What was spent is written first, so nothing that goes wrong below can hide it from the monthly limit.
  await recordSortRun(db, settings, run, now).catch(() => {});
  // Read again after the wait: a label the user set meanwhile must win over the sorter's answer.
  const existing = await getLabels(db, 'item', all.map((c) => c.target.key));
  const writes: SortWrite[] = [];
  const resend: string[] = [];
  const soon: string[] = [];
  const working = run.answers.size > 0;
  for (const c of all) {
    const row = existing.get(c.target.key);
    if (row && !retry(row)) continue;
    const answer = run.answers.get(c.target.key);
    // Never reached (too many in one upload, or the time ran out) while the sorter was answering: nothing failed, so
    // the device sends it at its next upload. Asked and unanswered, or nothing answered at all: it waits longer.
    if (!answer) (working && !run.asked.has(c.target.key) ? soon : resend).push(c.ids[c.ids.length - 1]!);
    writes.push({ target: c.target, existing: row, answer, unanswered: 'resend' });
  }
  await batchAll(db, sortLabelStatements(db, writes, now, (await loadSettings(db, true)).topics));
  return { resend, soon };
}

/** Today and yesterday are always recomputed; older records are "late" and invalidate snapshots. */
const LATE_DATA_MS = 36 * 3_600_000;
