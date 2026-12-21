/** Read queries shared by MCP tools and the dashboard. All are bounded (limits + cursors). */
import { VISIT_SELECT } from './panels';

export const MAX_LIMIT = 200;
export const DEFAULT_LIMIT = 50;
const RESPONSE_TEXT_CHARS = 1000;

function encodeCursor(t: number, rid: number) {
  return btoa(`${t}:${rid}`);
}
function decodeCursor(c: string | undefined | null): [number, number] | null {
  if (!c) return null;
  try {
    const [a, b] = atob(c).split(':').map(Number);
    return Number.isFinite(a) && Number.isFinite(b) ? [a!, b!] : null;
  } catch {
    return null;
  }
}

const lim = (n: number | undefined) => Math.max(1, Math.min(MAX_LIMIT, Math.floor(n ?? DEFAULT_LIMIT)));
const parseTopics = (t: string | null) => {
  if (!t) return [];
  try {
    const v = JSON.parse(t);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export interface ItemsSeenArgs {
  since: number;
  until: number;
  platform?: string;
  kind?: string;
  limit?: number;
  cursor?: string;
  full_text?: boolean;
}

export async function itemsSeen(db: D1Database, a: ItemsSeenArgs) {
  const where = ['i.first_seen_at >= ?', 'i.first_seen_at < ?'];
  const binds: unknown[] = [a.since, a.until];
  if (a.platform) where.push('i.platform = ?'), binds.push(a.platform);
  if (a.kind) where.push('i.kind = ?'), binds.push(a.kind);
  const cur = decodeCursor(a.cursor);
  if (cur) where.push('(i.first_seen_at > ? OR (i.first_seen_at = ? AND i.rid > ?))'), binds.push(cur[0], cur[0], cur[1]);
  const limit = lim(a.limit);
  const { results } = await db
    .prepare(
      `SELECT i.rid, i.id, i.visit_id, i.platform, i.platform_item_id, i.kind, i.surface, i.author, i.text, i.media_type,
         i.first_seen_at, i.dwell_ms, i.max_visible_pct, i.action, i.arrival, i.blocked_by, i.device_id,
         l.category AS category, l.topics AS topics, l.tone AS tone
       FROM item i LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
       WHERE ${where.join(' AND ')} ORDER BY i.first_seen_at, i.rid LIMIT ?`
    )
    .bind(...binds, limit + 1)
    .all<Record<string, unknown> & { rid: number; first_seen_at: number; text: string | null; topics: string | null }>();
  const page = results.slice(0, limit);
  return {
    items: page.map(({ rid: _rid, topics, text, ...r }) => ({
      ...r,
      first_seen_at: new Date(r.first_seen_at).toISOString(),
      blocked: r.blocked_by !== null,
      text: text && !a.full_text && text.length > RESPONSE_TEXT_CHARS ? `${text.slice(0, RESPONSE_TEXT_CHARS)}…` : text,
      topics: parseTopics(topics),
    })),
    next_cursor: results.length > limit ? encodeCursor(page[page.length - 1]!.first_seen_at, page[page.length - 1]!.rid) : null,
  };
}

/** A feed post's address: the one saved with it, else built from its id for the sites whose ids are post ids. Ads and other ids without a page get none. */
export const postUrl = (platform: string, id: string | null | undefined, saved?: string | null): string | null => {
  if (saved && /^https?:\/\//.test(saved)) return saved;
  if (!id) return null;
  if (platform === 'hn' && /^\d+$/.test(id)) return `https://news.ycombinator.com/item?id=${id}`;
  if (platform === 'x' && /^\d+$/.test(id)) return `https://x.com/i/status/${id}`;
  if (platform === 'instagram' && /^[A-Za-z0-9_-]{5,}$/.test(id)) return `https://www.instagram.com/p/${id}/`;
  return null;
};

export interface BookmarksArgs {
  platform?: string;
  /** Not yet read, read, or never opened; default all. */
  show?: 'unread' | 'read' | 'unopened';
  collection?: string;
  /** Words in the text, the author or your note. */
  q?: string;
  oldest?: boolean;
  /** The whole stored text (the dashboard's "Show all"); otherwise cut to RESPONSE_TEXT_CHARS like the other tools. */
  full_text?: boolean;
  limit?: number;
  cursor?: string;
}

/** A save on row i still stands: it is later than every Undo of the same post, on any visit. */
export const SAVE_STANDS = 'i.saved_at > coalesce((SELECT max(u.unsaved_at) FROM item u WHERE u.platform = i.platform AND u.platform_item_id = i.platform_item_id), -1)';

/** Row i is the one that stands for a saved post: its latest save, not undone since. */
export const SAVED_POST = `i.saved_at IS NOT NULL AND i.rid = (SELECT j.rid FROM item j WHERE j.platform = i.platform AND j.platform_item_id = i.platform_item_id AND j.saved_at IS NOT NULL ORDER BY j.saved_at DESC, j.rid DESC LIMIT 1) AND ${SAVE_STANDS}`;

/** Saved posts (Quiet Feed's Save, or the site's own bookmark button), newest save first; one row per post even if it was saved on several visits. */
export async function bookmarks(db: D1Database, a: BookmarksArgs) {
  // One row per post (its latest save), and only if that save is later than the latest Undo of the post on any visit:
  // an Undo takes the post back, not just the visit it was pressed on.
  const where = [SAVED_POST];
  const binds: unknown[] = [];
  if (a.platform) where.push('i.platform = ?'), binds.push(a.platform);
  const cur = decodeCursor(a.cursor);
  if (a.show === 'unread') where.push('b.read_at IS NULL');
  if (a.show === 'read') where.push('b.read_at IS NOT NULL');
  if (a.show === 'unopened') where.push('b.read_at IS NULL AND b.opened_at IS NULL');
  if (a.collection) where.push('b.collection = ?'), binds.push(a.collection);
  for (const w of (a.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8))
    where.push("instr(lower(coalesce(i.text, '') || ' ' || coalesce(i.author, '') || ' ' || coalesce(b.note, '')), ?) > 0"), binds.push(w);
  const [cmp, dir] = a.oldest ? ['>', 'ASC'] : ['<', 'DESC'];
  if (cur) where.push(`(i.saved_at ${cmp} ? OR (i.saved_at = ? AND i.rid ${cmp} ?))`), binds.push(cur[0], cur[0], cur[1]);
  const limit = lim(a.limit);
  const { results } = await db
    .prepare(
      `SELECT i.rid, i.platform, i.platform_item_id, i.kind, i.author, i.text, i.media_type, i.url, i.saved_at,
         i.first_seen_at, i.dwell_ms, i.arrival, l.category AS category, l.topics AS topics, b.read_at, b.opened_at, b.collection, b.note
       FROM item i LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
       LEFT JOIN bookmark b ON b.platform = i.platform AND b.platform_item_id = i.platform_item_id
       WHERE ${where.join(' AND ')} ORDER BY i.saved_at ${dir}, i.rid ${dir} LIMIT ?`
    )
    .bind(...binds, limit + 1)
    .all<{
      rid: number; platform: string; platform_item_id: string; kind: string; author: string | null; text: string | null;
      media_type: string | null; url: string | null; saved_at: number; first_seen_at: number; dwell_ms: number; arrival: string;
      category: string | null; topics: string | null; read_at: number | null; opened_at: number | null; collection: string | null; note: string | null;
    }>();
  const page = results.slice(0, limit);
  return {
    bookmarks: page.map(({ rid: _rid, topics, text, read_at, opened_at, ...r }) => ({
      ...r,
      url: postUrl(r.platform, r.platform_item_id, r.url),
      read: read_at !== null,
      opened: opened_at !== null,
      saved_at: new Date(r.saved_at).toISOString(),
      first_seen_at: new Date(r.first_seen_at).toISOString(),
      text: text && !a.full_text && text.length > RESPONSE_TEXT_CHARS ? `${text.slice(0, RESPONSE_TEXT_CHARS)}…` : text,
      topics: parseTopics(topics),
    })),
    next_cursor: results.length > limit ? encodeCursor(page[page.length - 1]!.saved_at, page[page.length - 1]!.rid) : null,
  };
}

export interface VisitsArgs {
  since: number;
  until: number;
  domain?: string;
  limit?: number;
  cursor?: string;
}

export async function visits(db: D1Database, a: VisitsArgs) {
  const where = ['v.started_at >= ?', 'v.started_at < ?'];
  const binds: unknown[] = [a.since, a.until];
  if (a.domain) {
    const d = a.domain.toLowerCase().replace(/^www\./, '');
    where.push('(v.domain = ? OR v.domain LIKE ?)');
    binds.push(d, `%.${d}`);
  }
  const cur = decodeCursor(a.cursor);
  if (cur) where.push('(v.started_at > ? OR (v.started_at = ? AND v.rid > ?))'), binds.push(cur[0], cur[0], cur[1]);
  const limit = lim(a.limit);
  const sql = VISIT_SELECT.replace('SELECT v.id,', 'SELECT v.rid, v.title, v.excerpt, v.surface AS surface_id, v.open_ms, v.max_scroll_pct, v.feed_mode, v.blocker_active, v.id,');
  const { results } = await db
    .prepare(`${sql} WHERE ${where.join(' AND ')} ORDER BY v.started_at, v.rid LIMIT ?`)
    .bind(...binds, limit + 1)
    .all<Record<string, unknown> & { rid: number; started_at: number; end_at: number; published_ms: number | null; topics: string | null }>();
  const page = results.slice(0, limit);
  return {
    visits: page.map(({ rid: _rid, surface_id: _s, topics, published_ms, ...r }) => ({
      ...r,
      started_at: new Date(r.started_at).toISOString(),
      end_at: new Date(r.end_at).toISOString(),
      published_at: published_ms ? new Date(published_ms).toISOString() : null,
      topics: parseTopics(topics),
    })),
    next_cursor: results.length > limit ? encodeCursor(page[page.length - 1]!.started_at, page[page.length - 1]!.rid) : null,
  };
}

/** Turns free text into a safe FTS5 query: every word quoted, all words required. */
export function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}_]+/gu)?.slice(0, 12) ?? [];
  if (!words.length) return null;
  return words.map((w) => `"${w.replace(/"/g, '')}"`).join(' ');
}

export async function search(db: D1Database, query: string, since: number | null, limit?: number) {
  const fts = ftsQuery(query);
  if (!fts) return { visits: [], items: [] };
  const n = lim(limit ?? 20);
  const vs = await db
    .prepare(
      `SELECT v.id, v.url, v.domain, v.title, snippet(visit_fts, -1, '[', ']', '…', 16) AS snippet, v.started_at, v.engaged_ms,
         v.read_state, bm25(visit_fts) AS score
       FROM visit_fts JOIN visit v ON v.rid = visit_fts.rowid
       WHERE visit_fts MATCH ? AND v.started_at >= ? ORDER BY score LIMIT ?`
    )
    .bind(fts, since ?? 0, n)
    .all<{ started_at: number; score: number }>();
  const is = await db
    .prepare(
      `SELECT i.id, i.platform, i.platform_item_id, i.kind, i.author, i.url, snippet(item_fts, -1, '[', ']', '…', 16) AS snippet,
         i.first_seen_at, i.dwell_ms, i.arrival, bm25(item_fts) AS score
       FROM item_fts JOIN item i ON i.rid = item_fts.rowid
       WHERE item_fts MATCH ? AND i.first_seen_at >= ? ORDER BY score LIMIT ?`
    )
    .bind(fts, since ?? 0, n)
    .all<{ first_seen_at: number; score: number }>();
  return {
    visits: vs.results.map(({ score: _s, ...r }) => ({ ...r, started_at: new Date(r.started_at).toISOString() })),
    items: is.results.map(({ score: _s, ...r }) => ({ ...r, first_seen_at: new Date(r.first_seen_at).toISOString() })),
  };
}
