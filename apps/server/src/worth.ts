/** "Was it worth it?": about ten things you spent time on in a week, each answered yes or no (decided 2026-12-22). */
import { postUrl } from './queries';
import { NON_SOURCE_PLATFORMS, PLATFORM_HOSTS, type Settings, isUserExcluded } from './settings';
import { isDay, mondayOf, weekBounds } from './time';

export const WORTH_PICKS = 10;
const PER_SOURCE = 2;
const MIN_PAGE_MS = 60_000;
const MIN_POST_MS = 8_000;
/** Kinds of feed item never asked about. */
const KINDS_OFF: readonly string[] = ['ad', 'suggested_account', 'other'];

export interface WorthPick {
  target_type: 'url' | 'item';
  target: string;
  source: string;
  platform: string | null;
  title: string;
  href: string | null;
  ms: number;
  worth: boolean | null;
  /** Posts only: when you first saw it, and the category it was sorted into. Nothing of its words is kept. */
  at: number | null;
  category: string | null;
}

/** The week's picks: pages and posts in turn, longest first, at most two from one source while there are others. */
export async function worthPicks(db: D1Database, settings: Settings, weekStart: string): Promise<WorthPick[]> {
  const wb = weekBounds(weekStart, settings.home_tz);
  const pages = await db
    .prepare(
      `SELECT v.url AS target, v.domain AS source, max(v.title) AS title, sum(v.engaged_ms) AS ms, w.worth, w.week_start AS week
       FROM visit v LEFT JOIN worth w ON w.target_type = 'url' AND w.target = v.url
       WHERE v.started_at >= ? AND v.started_at < ? AND v.page_type NOT IN ('feed', 'search')
       GROUP BY v.url HAVING ms >= ? ORDER BY ms DESC, target LIMIT 80`
    )
    .bind(wb.start, wb.end, MIN_PAGE_MS)
    .all<{ target: string; source: string; title: string; ms: number; worth: number | null; week: string | null }>();
  const posts = await db
    .prepare(
      `SELECT i.platform, i.platform_item_id AS pid, max(i.author) AS author, min(i.first_seen_at) AS at, max(l.category) AS category, sum(i.dwell_ms) AS ms,
         w.worth, w.week_start AS week
       FROM item i LEFT JOIN worth w ON w.target_type = 'item' AND w.target = i.platform || ':' || i.platform_item_id
       LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
       WHERE i.first_seen_at >= ? AND i.first_seen_at < ? AND i.blocked_by IS NULL
         AND i.kind NOT IN (${KINDS_OFF.map((k) => `'${k}'`).join(',')}) AND i.platform NOT IN (${NON_SOURCE_PLATFORMS.map((p) => `'${p}'`).join(',')})
       GROUP BY i.platform, i.platform_item_id HAVING ms >= ? ORDER BY ms DESC, pid LIMIT 80`
    )
    .bind(wb.start, wb.end, MIN_POST_MS)
    .all<{ platform: string; pid: string; author: string | null; at: number; category: string | null; ms: number; worth: number | null; week: string | null }>();

  // Asked once: something answered in another week isn't asked again.
  const mine = (r: { worth: number | null; week: string | null }) => r.worth === null || r.week === wb.weekStart;
  const yes = (w: number | null) => (w === null ? null : w === 1);
  const a: WorthPick[] = pages.results
    .filter((r) => mine(r) && !isUserExcluded(settings, r.source))
    .map((r) => ({ target_type: 'url', target: r.target, source: r.source, platform: null, title: r.title || r.target, href: /^https?:\/\//.test(r.target) ? r.target : null, ms: r.ms, worth: yes(r.worth), at: null, category: null }));
  const b: WorthPick[] = posts.results
    .filter((r) => mine(r) && !isUserExcluded(settings, PLATFORM_HOSTS[r.platform] ?? r.platform))
    .map((r) => ({
      target_type: 'item', target: `${r.platform}:${r.pid}`, source: `${r.platform}:${r.author ?? ''}`, platform: r.platform,
      // A post's words are not kept: the page names it by its account, category and time, with its link.
      title: '', href: postUrl(r.platform, r.pid), ms: r.ms, worth: yes(r.worth), at: r.at, category: r.category,
    }));

  // Answered ones always stay, so late uploads never make an answer vanish from its week.
  const out = [...a, ...b].filter((p) => p.worth !== null).slice(0, WORTH_PICKS);
  const used = new Map<string, number>();
  for (const p of out) used.set(p.source, (used.get(p.source) ?? 0) + 1);
  const turn: WorthPick[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) turn.push(...[a[i], b[i]].filter((p): p is WorthPick => !!p && p.worth === null));
  for (const capped of [true, false]) {
    for (const p of turn) {
      if (out.length >= WORTH_PICKS) break;
      if (out.includes(p) || (capped && (used.get(p.source) ?? 0) >= PER_SOURCE)) continue;
      used.set(p.source, (used.get(p.source) ?? 0) + 1);
      out.push(p);
    }
  }
  return out.sort((x, y) => y.ms - x.ms || (x.target < y.target ? -1 : 1));
}

/** Stores (or with null clears) an answer. Only for something actually recorded. False if it isn't. */
export async function setWorth(db: D1Database, a: { target_type: unknown; target: unknown; worth: unknown; week: unknown }, now = Date.now()): Promise<boolean> {
  if ((a.target_type !== 'url' && a.target_type !== 'item') || typeof a.target !== 'string' || !a.target || a.target.length > 4096) return false;
  if (a.worth === null) {
    await db.prepare('DELETE FROM worth WHERE target_type = ? AND target = ?').bind(a.target_type, a.target).run();
    return true;
  }
  if (typeof a.worth !== 'boolean' || typeof a.week !== 'string' || !isDay(a.week)) return false;
  const row =
    a.target_type === 'url'
      ? await db.prepare('SELECT domain AS source FROM visit WHERE url = ? LIMIT 1').bind(a.target).first<{ source: string }>()
      : await db
          .prepare(`SELECT platform || ':' || coalesce(author, '') AS source FROM item WHERE platform = ? AND platform_item_id = ? ORDER BY author IS NULL LIMIT 1`)
          .bind(a.target.slice(0, a.target.indexOf(':')), a.target.slice(a.target.indexOf(':') + 1))
          .first<{ source: string }>();
  if (!row) return false;
  await db
    .prepare(
      `INSERT INTO worth (target_type, target, source, worth, week_start, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(target_type, target) DO UPDATE SET worth = excluded.worth, week_start = excluded.week_start, at = excluded.at`
    )
    .bind(a.target_type, a.target, row.source, a.worth ? 1 : 0, mondayOf(a.week), now)
    .run();
  return true;
}


export interface Earner {
  source: string;
  account: boolean;
  yes: number;
  no: number;
  ms: number;
}

/** Sources you have answered about at least twice, with their time in [from, to): the ones that cost most and gave least first. */
export async function whoEarns(db: D1Database, from: number, to: number): Promise<Earner[]> {
  const { results } = await db
    .prepare(
      `SELECT w.source, w.target_type = 'item' AS account, sum(w.worth) AS yes, sum(1 - w.worth) AS no,
         CASE WHEN w.target_type = 'item'
           THEN (SELECT coalesce(sum(i.dwell_ms), 0) FROM item i WHERE i.platform = substr(w.source, 1, instr(w.source, ':') - 1) AND i.author = substr(w.source, instr(w.source, ':') + 1) AND i.first_seen_at >= ?1 AND i.first_seen_at < ?2 AND i.blocked_by IS NULL)
           ELSE (SELECT coalesce(sum(v.engaged_ms), 0) FROM visit v WHERE v.domain = w.source AND v.started_at >= ?1 AND v.started_at < ?2) END AS ms
       FROM worth w WHERE w.source NOT LIKE '%:' GROUP BY w.target_type, w.source HAVING count(*) >= 2 LIMIT 200`
    )
    .bind(from, to)
    .all<{ source: string; account: number; yes: number; no: number; ms: number }>();
  return results
    .map((r) => ({ ...r, account: r.account === 1 }))
    .sort((a, b) => a.yes / (a.yes + a.no) - b.yes / (b.yes + b.no) || b.ms - a.ms);
}
