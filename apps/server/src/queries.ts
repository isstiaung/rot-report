/** Read queries shared by MCP tools and the dashboard. All are bounded (limits + cursors). */
import { VISIT_SELECT } from './panels';

export const MAX_LIMIT = 200;
export const DEFAULT_LIMIT = 50;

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
const parseTopics = (t: string | null): string[] => {
  if (!t) return [];
  try {
    const v: unknown = JSON.parse(t);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** A feed post's address, built from its id for the sites whose ids are post ids. Ads and other ids without a page get none. */
export const postUrl = (platform: string, id: string | null | undefined): string | null => {
  if (!id) return null;
  if (platform === 'hn' && /^\d+$/.test(id)) return `https://news.ycombinator.com/item?id=${id}`;
  if (platform === 'x' && /^\d+$/.test(id)) return `https://x.com/i/status/${id}`;
  if (platform === 'instagram' && /^[A-Za-z0-9_-]{5,}$/.test(id)) return `https://www.instagram.com/p/${id}/`;
  return null;
};

/** What narrows a list of posts. The words of a post are never stored, so there is nothing here that matches them. */
export interface PostFilters {
  platform?: string;
  kind?: string;
  category?: string;
  topic?: string;
  /** The account that posted it: the whole name, in either case, with or without a leading @. */
  account?: string;
}

export interface ItemsSeenArgs extends PostFilters {
  since: number;
  until: number;
  limit?: number;
  cursor?: string;
}

/** Everything kept about a post. Never its words (`text`), and none of the columns left over from bookmarks. */
const POST_COLUMNS = `i.rid, i.id, i.visit_id, i.platform, i.platform_item_id, i.kind, i.surface, i.author, i.media_type,
  i.first_seen_at, i.dwell_ms, i.max_visible_pct, i.action, i.arrival, i.blocked_by, i.device_id,
  l.category AS category, l.topics AS topics, l.tone AS tone`;
const POST_FROM = `FROM item i LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id`;
interface PostRow {
  rid: number;
  id: string;
  visit_id: string;
  platform: string;
  platform_item_id: string;
  kind: string;
  surface: string | null;
  author: string | null;
  media_type: string | null;
  first_seen_at: number;
  dwell_ms: number;
  max_visible_pct: number;
  action: string;
  arrival: string;
  blocked_by: string | null;
  device_id: string;
  category: string | null;
  topics: string | null;
  tone: string | null;
}

const accountName = (a: string) => a.trim().replace(/^@/, '');
/** A LIKE pattern that finds `s` anywhere, with LIKE's own wildcards taken literally. */
const containing = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

function postWhere(a: PostFilters, where: string[], binds: unknown[]) {
  if (a.platform) where.push('i.platform = ?'), binds.push(a.platform);
  if (a.kind) where.push('i.kind = ?'), binds.push(a.kind);
  if (a.category) where.push('l.category = ?'), binds.push(a.category);
  if (a.topic) where.push('json_valid(l.topics) AND EXISTS (SELECT 1 FROM json_each(l.topics) t WHERE t.value = ?)'), binds.push(a.topic.trim().toLowerCase());
  if (a.account && accountName(a.account)) where.push('i.author = ? COLLATE NOCASE'), binds.push(accountName(a.account));
}

const postOut = ({ rid: _rid, topics, ...r }: PostRow) => ({
  ...r,
  first_seen_at: new Date(r.first_seen_at).toISOString(),
  blocked: r.blocked_by !== null,
  url: postUrl(r.platform, r.platform_item_id),
  topics: parseTopics(topics),
});

/** Posts seen between two times, oldest first. */
export async function itemsSeen(db: D1Database, a: ItemsSeenArgs) {
  const where = ['i.first_seen_at >= ?', 'i.first_seen_at < ?'];
  const binds: unknown[] = [a.since, a.until];
  postWhere(a, where, binds);
  const cur = decodeCursor(a.cursor);
  if (cur) where.push('(i.first_seen_at > ? OR (i.first_seen_at = ? AND i.rid > ?))'), binds.push(cur[0], cur[0], cur[1]);
  const limit = lim(a.limit);
  const { results } = await db
    .prepare(`SELECT ${POST_COLUMNS} ${POST_FROM} WHERE ${where.join(' AND ')} ORDER BY i.first_seen_at, i.rid LIMIT ?`)
    .bind(...binds, limit + 1)
    .all<PostRow>();
  const page = results.slice(0, limit);
  return {
    items: page.map(postOut),
    next_cursor: results.length > limit ? encodeCursor(page[page.length - 1]!.first_seen_at, page[page.length - 1]!.rid) : null,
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

export interface FindArgs extends PostFilters {
  /** Words. Pages: every word must be in the title or excerpt. Posts: the account name must contain it. */
  query?: string;
  since?: number | null;
  until?: number | null;
  limit?: number;
  /** For the next page of posts. */
  cursor?: string;
}

/**
 * Find: pages by the words in their title or excerpt, and posts by what is kept about them (site, category, topic,
 * account and time), newest first. Post text is never stored, so no words are matched against posts.
 */
export async function search(db: D1Database, a: FindArgs) {
  const n = lim(a.limit ?? 20);
  const since = a.since ?? 0;
  const until = a.until ?? Number.MAX_SAFE_INTEGER;
  const query = (a.query ?? '').trim();
  const fts = ftsQuery(query);
  const vs = fts
    ? (
        await db
          .prepare(
            `SELECT v.id, v.url, v.domain, v.title, snippet(visit_fts, -1, '[', ']', '…', 16) AS snippet, v.started_at, v.engaged_ms,
               v.read_state, bm25(visit_fts) AS score
             FROM visit_fts JOIN visit v ON v.rid = visit_fts.rowid
             WHERE visit_fts MATCH ? AND v.started_at >= ? AND v.started_at < ? ORDER BY score LIMIT ?`
          )
          .bind(fts, since, until, n)
          .all<{ started_at: number; score: number }>()
      ).results
    : [];

  const where = ['i.first_seen_at >= ?', 'i.first_seen_at < ?'];
  const binds: unknown[] = [since, until];
  postWhere(a, where, binds);
  if (accountName(query)) where.push(`i.author LIKE ? ESCAPE '\\'`), binds.push(containing(accountName(query)));
  const cur = decodeCursor(a.cursor);
  if (cur) where.push('(i.first_seen_at < ? OR (i.first_seen_at = ? AND i.rid < ?))'), binds.push(cur[0], cur[0], cur[1]);
  const { results: is } = await db
    .prepare(`SELECT ${POST_COLUMNS} ${POST_FROM} WHERE ${where.join(' AND ')} ORDER BY i.first_seen_at DESC, i.rid DESC LIMIT ?`)
    .bind(...binds, n + 1)
    .all<PostRow>();
  const page = is.slice(0, n);
  return {
    visits: vs.map(({ score: _s, ...r }) => ({ ...r, started_at: new Date(r.started_at).toISOString() })),
    items: page.map(postOut),
    next_cursor: is.length > n ? encodeCursor(page[page.length - 1]!.first_seen_at, page[page.length - 1]!.rid) : null,
  };
}
