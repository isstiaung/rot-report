/** Daily aggregates (PRD §5 aggregate_daily) and the adapter health canary (PRD §11.5). */
import { platformForDomain, platformHosts } from './definitions';
import { sendEmail } from './email';
import type { Env } from './env';
import { ruleFor } from './labels';
import { computeChecks } from './panels';
import { PLATFORM_HOSTS, type Settings, textPolicyFor } from './settings';
import { addDays, dayStart, isDay, localDay } from './time';
import { batchAll, escapeHtml, median } from './util';

// ------------------------------------------------------------------------------------------- aggregates

/** Recomputes aggregate_daily for one local day (records' own tz). */
export async function computeAggregatesForDay(db: D1Database, settings: Settings, day: string, now = Date.now()): Promise<number> {
  const hosts = await platformHosts(db);
  const { results: items } = await db
    .prepare(
      `SELECT platform, kind, count(*) AS impressions, count(DISTINCT platform_item_id) AS unique_items,
         sum(blocked_by IS NOT NULL) AS blocked
       FROM item WHERE local_day = ? GROUP BY platform, kind`
    )
    .bind(day)
    .all<{ platform: string; kind: string; impressions: number; unique_items: number; blocked: number }>();
  // Visits of that local day plus a little before, so the first check has its "previous visit".
  const { results: visits } = await db
    .prepare(
      `SELECT v.domain, v.page_type, v.started_at, coalesce(v.ended_at, v.last_heartbeat_at) AS end_at, v.engaged_ms, v.local_day,
         ld.category AS category
       FROM visit v LEFT JOIN label ld ON ld.target_type = 'domain' AND ld.target = v.domain
       WHERE v.local_day IN (?, ?)`
    )
    .bind(addDays(day, -1), day)
    .all<{ domain: string; page_type: string; started_at: number; end_at: number; engaged_ms: number; local_day: string; category: string | null }>();
  const withCat = visits.map((v) => (v.category ? v : { ...v, category: ruleFor(settings, v.domain)?.category ?? null }));
  const checks = computeChecks(withCat, settings.thresholds.check_gap_ms).filter((v) => v.local_day === day);
  const byPlatform = new Map<string, { engaged: number; checks: number }>();
  for (const v of withCat) {
    if (v.local_day !== day) continue;
    const p = platformForDomain(hosts, v.domain) ?? 'web';
    const e = byPlatform.get(p) ?? { engaged: 0, checks: 0 };
    e.engaged += v.engaged_ms;
    byPlatform.set(p, e);
  }
  for (const c of checks) {
    const p = platformForDomain(hosts, c.domain) ?? 'web';
    const e = byPlatform.get(p) ?? { engaged: 0, checks: 0 };
    e.checks++;
    byPlatform.set(p, e);
  }
  const stmts: D1PreparedStatement[] = [db.prepare('DELETE FROM aggregate_daily WHERE day = ?').bind(day)];
  const ins = `INSERT INTO aggregate_daily (day, platform, kind, impressions, unique_items, blocked, checks, engaged_ms, computed_at) VALUES (?,?,?,?,?,?,?,?,?)`;
  for (const i of items) stmts.push(db.prepare(ins).bind(day, i.platform, i.kind, i.impressions, i.unique_items, i.blocked, 0, 0, now));
  for (const [p, e] of byPlatform) stmts.push(db.prepare(ins).bind(day, p, '_visits', 0, 0, 0, e.checks, e.engaged, now));
  await batchAll(db, stmts);
  return stmts.length - 1;
}

export interface DailyAggregateRow {
  day: string;
  platform: string;
  kind: string;
  impressions: number;
  unique_items: number;
  blocked: number;
  checks: number;
  engaged_ms: number;
}

/** Reads aggregates for a date range, computing missing past days on demand (at most 92 days). */
export async function dailyAggregates(db: D1Database, settings: Settings, since: string, until: string, now = Date.now()): Promise<DailyAggregateRow[]> {
  if (!isDay(since) || !isDay(until) || until < since) throw new Error('since/until must be YYYY-MM-DD with since <= until');
  const days: string[] = [];
  for (let d = since; d <= until && days.length < 92; d = addDays(d, 1)) days.push(d);
  const today = localDay(now, settings.home_tz);
  const { results: have } = await db
    .prepare('SELECT DISTINCT day FROM aggregate_daily WHERE day >= ? AND day <= ?')
    .bind(since, days[days.length - 1]!)
    .all<{ day: string }>();
  const haveSet = new Set(have.map((r) => r.day));
  // Today (and missing days) are computed fresh; settled past days come from the table.
  for (const d of days) if (!haveSet.has(d) || d >= addDays(today, -1)) await computeAggregatesForDay(db, settings, d, now);
  const { results } = await db
    .prepare(
      `SELECT day, platform, kind, impressions, unique_items, blocked, checks, engaged_ms FROM aggregate_daily
       WHERE day >= ? AND day <= ? ORDER BY day, platform, kind`
    )
    .bind(since, days[days.length - 1]!)
    .all<DailyAggregateRow>();
  return results;
}

// ------------------------------------------------------------------------------------------- canary

export interface CanaryDay {
  platform: string;
  day: string;
  visits: number;
  engaged_feed_ms: number;
  items: number;
  unknown_surface_visits: number;
  /**
   * Posts shown (not hidden, not ads or suggestions), and how many of them arrived with no account or without their own
   * words. A post read only by a stand-in (an image description) counts as without: if a site changes its page so that
   * captions are no longer found, the stand-ins must not hide it.
   */
  posts: number;
  no_author: number;
  no_text: number;
}

export async function computeCanaryDay(db: D1Database, settings: Settings, day: string, now = Date.now()): Promise<CanaryDay[]> {
  const tz = settings.home_tz;
  const start = dayStart(day, tz);
  const end = dayStart(addDays(day, 1), tz);
  const hosts = await platformHosts(db);
  const { results: visits } = await db
    .prepare(`SELECT domain, page_type, engaged_ms, surface FROM visit WHERE started_at >= ? AND started_at < ?`)
    .bind(start, end)
    .all<{ domain: string; page_type: string; engaged_ms: number; surface: string | null }>();
  const { results: items } = await db
    .prepare(
      `SELECT platform, count(*) AS n,
         coalesce(sum(${SHOWN_POST}), 0) AS posts,
         coalesce(sum(${SHOWN_POST} AND coalesce(author, '') = ''), 0) AS no_author,
         coalesce(sum(${SHOWN_POST} AND (has_text = 0 OR text_stand_in = 1) AND received_at - first_seen_at < ${LATE_MS}), 0) AS no_text
       FROM item WHERE first_seen_at >= ? AND first_seen_at < ? GROUP BY platform`
    )
    .bind(start, end)
    .all<{ platform: string; n: number; posts: number; no_author: number; no_text: number }>();
  const out = new Map<string, CanaryDay>();
  for (const id of Object.keys(hosts)) out.set(id, { platform: id, day, visits: 0, engaged_feed_ms: 0, items: 0, unknown_surface_visits: 0, posts: 0, no_author: 0, no_text: 0 });
  for (const v of visits) {
    const p = platformForDomain(hosts, v.domain);
    if (!p) continue;
    const e = out.get(p)!;
    if (v.page_type !== 'feed') continue;
    e.visits++;
    e.engaged_feed_ms += v.engaged_ms;
    if (!v.surface) e.unknown_surface_visits++;
  }
  for (const i of items) {
    const e = out.get(i.platform);
    if (!e) continue;
    e.items += i.n;
    e.posts += i.posts;
    e.no_author += i.no_author;
    e.no_text += i.no_text;
  }
  const rows = [...out.values()];
  await batchAll(
    db,
    rows.map((r) =>
      db
        .prepare(
          `INSERT INTO canary_daily (platform, day, visits, engaged_feed_ms, items, unknown_surface_visits, posts, no_author, no_text, computed_at) VALUES (?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(platform, day) DO UPDATE SET visits = excluded.visits, engaged_feed_ms = excluded.engaged_feed_ms,
           items = excluded.items, unknown_surface_visits = excluded.unknown_surface_visits, posts = excluded.posts,
           no_author = excluded.no_author, no_text = excluded.no_text, computed_at = excluded.computed_at`
        )
        .bind(r.platform, r.day, r.visits, r.engaged_feed_ms, r.items, r.unknown_surface_visits, r.posts, r.no_author, r.no_text, now)
    )
  );
  return rows;
}

export interface CanaryFinding {
  platform: string;
  day: string;
  metric: 'items_per_feed_minute' | 'surface_identified_share' | 'posts_with_account_share' | 'posts_with_text_share';
  value: number;
  median: number;
}

/** SQL: a post the user was shown, of a kind that normally has an account and words. */
const SHOWN_POST = `(blocked_by IS NULL AND kind IN ('post', 'reply', 'quote', 'repost', 'reel', 'video'))`;
/**
 * A post uploaded a day or more after it was seen arrives without its words on purpose (the device drops text after
 * 24 hours), so it does not count as "arrived with no words".
 */
const LATE_MS = 86_400_000;
/** Fewer posts than this in a day say nothing about a share. */
const MIN_POSTS = 20;
const withAccount = (d: CanaryDay) => (d.posts > 0 ? 1 - d.no_author / d.posts : 0);
const withText = (d: CanaryDay) => (d.posts > 0 ? 1 - d.no_text / d.posts : 0);

const itemsPerMin = (d: CanaryDay) => (d.engaged_feed_ms > 0 ? d.items / (d.engaged_feed_ms / 60000) : 0);
const surfaceShare = (d: CanaryDay) => (d.visits > 0 ? 1 - d.unknown_surface_visits / d.visits : 0);

/**
 * PRD §11.5: an adapter whose daily rate drops by more than `drop_frac` from its own trailing median (days with enough
 * feed time only) is flagged. Needs at least 3 qualifying history days.
 */
export function evaluateCanary(today: CanaryDay, history: CanaryDay[], settings: Settings): CanaryFinding[] {
  const minMs = settings.canary.min_engaged_min * 60000;
  if (today.engaged_feed_ms < minMs) return [];
  const qualifying = history.filter((h) => h.engaged_feed_ms >= minMs);
  if (qualifying.length < 3) return [];
  const findings: CanaryFinding[] = [];
  const keep = 1 - settings.canary.drop_frac;
  const m1 = median(qualifying.map(itemsPerMin))!;
  if (m1 > 0 && itemsPerMin(today) < m1 * keep) {
    findings.push({ platform: today.platform, day: today.day, metric: 'items_per_feed_minute', value: itemsPerMin(today), median: m1 });
  }
  const m2 = median(qualifying.map(surfaceShare))!;
  if (m2 > 0 && surfaceShare(today) < m2 * keep) {
    findings.push({ platform: today.platform, day: today.day, metric: 'surface_identified_share', value: surfaceShare(today), median: m2 });
  }
  // A site can change its layout so that posts are still counted but arrive hollow: no account, or no words to sort.
  // The count above would not notice. Days from before these were counted (posts = 0) are left out of the history.
  const counted = qualifying.filter((h) => (h.posts ?? 0) >= MIN_POSTS);
  // A site the owner set to keep no post text, or no account names, arrives hollow on purpose: nothing to flag.
  const host = PLATFORM_HOSTS[today.platform];
  const wanted = !host || textPolicyFor(settings, host, { adapter: true }) === 'full';
  if (wanted && (today.posts ?? 0) >= MIN_POSTS && counted.length >= 3) {
    for (const [metric, share] of [['posts_with_account_share', withAccount], ['posts_with_text_share', withText]] as const) {
      const m = median(counted.map(share))!;
      if (m > 0 && share(today) < m * keep) findings.push({ platform: today.platform, day: today.day, metric, value: share(today), median: m });
    }
  }
  return findings;
}

export async function runCanary(env: Env, settings: Settings, day: string, now = Date.now()): Promise<CanaryFinding[]> {
  const db = env.DB;
  const todayRows = await computeCanaryDay(db, settings, day, now);
  const windowStart = addDays(day, -settings.canary.window_days);
  const findings: CanaryFinding[] = [];
  for (const t of todayRows) {
    const { results: hist } = await db
      .prepare('SELECT * FROM canary_daily WHERE platform = ? AND day >= ? AND day < ? ORDER BY day')
      .bind(t.platform, windowStart, day)
      .all<CanaryDay>();
    const f = evaluateCanary(t, hist, settings);
    findings.push(...f);
    // Recovery closes open alerts for this platform.
    if (!f.length && t.engaged_feed_ms >= settings.canary.min_engaged_min * 60000) {
      await db.prepare('UPDATE canary_alert SET resolved_at = ? WHERE platform = ? AND resolved_at IS NULL AND day < ?').bind(now, t.platform, day).run();
    }
  }
  const fresh: CanaryFinding[] = [];
  for (const f of findings) {
    const r = await db
      .prepare('INSERT OR IGNORE INTO canary_alert (platform, day, metric, value, median, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(f.platform, f.day, f.metric, f.value, f.median, now)
      .run();
    if ((r.meta.changes ?? 0) > 0) fresh.push(f);
  }
  if (fresh.length) {
    try {
      await sendEmail(env, canaryEmail(env, fresh));
      await db.prepare('UPDATE canary_alert SET emailed_at = ? WHERE emailed_at IS NULL AND day = ?').bind(now, day).run();
    } catch {
      /* the dashboard still shows the alert; the next run retries unsent alerts */
    }
  }
  // Retry alerts that failed to send earlier (within the 2-day promise).
  const { results: unsent } = await db
    .prepare('SELECT platform, day, metric, value, median FROM canary_alert WHERE emailed_at IS NULL AND resolved_at IS NULL AND day < ? AND day >= ?')
    .bind(day, addDays(day, -2))
    .all<CanaryFinding>();
  if (unsent.length) {
    try {
      await sendEmail(env, canaryEmail(env, unsent));
      await db.prepare('UPDATE canary_alert SET emailed_at = ? WHERE emailed_at IS NULL AND day < ?').bind(now, day).run();
    } catch {
      /* try again tomorrow */
    }
  }
  return findings;
}

const METRIC_TEXT: Record<CanaryFinding['metric'], string> = {
  items_per_feed_minute: 'feed items recorded per minute of feed time',
  surface_identified_share: 'share of feed visits with a known surface',
  posts_with_account_share: 'share of posts that arrived with their account',
  posts_with_text_share: 'share of posts that arrived with their own words (image descriptions not counted)',
};

export function canaryEmail(env: Env, findings: CanaryFinding[]) {
  const origin = env.PUBLIC_ORIGIN.replace(/\/$/, '');
  const lines = findings.map(
    (f) => `${f.platform} on ${f.day}: ${METRIC_TEXT[f.metric]} was ${f.value.toFixed(2)}, against a ${f.median.toFixed(2)} median for the last two weeks.`
  );
  const text = [
    'A site adapter may have stopped recording.',
    '',
    ...lines,
    '',
    'This usually means the site changed its layout. Fix the site definition, run its tests, and publish it; devices pick it up within 6 hours.',
    '',
    `Health page: ${origin}/app/health`,
  ].join('\n');
  const html = `<!doctype html><html><body style="font:15px/1.5 -apple-system,system-ui,sans-serif;color:#1f2328;max-width:36rem;margin:0 auto;padding:1rem">
<h1 style="font-size:1.2rem">A site adapter may have stopped recording</h1>
<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>
<p>This usually means the site changed its layout. Fix the site definition, run its tests, and publish it; devices pick it up within 6 hours.</p>
<p><a href="${escapeHtml(origin)}/app/health">Open the health page</a></p></body></html>`;
  return { subject: `Rot Report: ${[...new Set(findings.map((f) => f.platform))].join(', ')} adapter check`, text, html };
}
