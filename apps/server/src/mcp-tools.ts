/** MCP tool implementations, free of the MCP SDK so they can be unit-tested. */
import { dailyAggregates } from './daily';
import type { Env } from './env';
import { computeWeek, shownTargets } from './panels';
import { type PostFilters, itemsSeen, search, visits } from './queries';
import { loadSettings, type Settings } from './settings';
import { addDays, isDay, parseInstant, weekStartOf } from './time';
import { getStoredSummary } from './weekly';

const MAX_RANGE_MS = 366 * 86_400_000;

function range(settings: Settings, since: string, until: string) {
  const s = parseInstant(since, settings.home_tz);
  const u = parseInstant(until, settings.home_tz, true);
  if (s === null || u === null) throw new Error('since and until must be ISO dates or datetimes');
  if (u <= s) throw new Error('until must be after since');
  if (u - s > MAX_RANGE_MS) throw new Error('range is limited to one year; page through shorter ranges');
  return { since: s, until: u };
}

export function resolveWeek(settings: Settings, week: string | undefined, dflt: 'last' | 'current', now = Date.now()): string {
  const current = weekStartOf(now, settings.home_tz);
  const w = week?.trim() || dflt;
  if (w === 'current' || w === 'this') return current;
  if (w === 'last' || w === 'previous') return addDays(current, -7);
  if (isDay(w)) return weekStartOf(parseInstant(w, settings.home_tz)! + 12 * 3_600_000, settings.home_tz);
  throw new Error('week must be "last", "current" or a YYYY-MM-DD date');
}

const filters = (a: PostFilters): PostFilters => ({ platform: a.platform, kind: a.kind, category: a.category, topic: a.topic, account: a.account });

export function mcpTools(env: Env) {
  const db = env.DB;
  return {
    async items_seen(a: { since: string; until: string; limit?: number; cursor?: string } & PostFilters) {
      const s = await loadSettings(db);
      return itemsSeen(db, { ...range(s, a.since, a.until), ...filters(a), limit: a.limit, cursor: a.cursor });
    },
    async visits(a: { since: string; until: string; domain?: string; limit?: number; cursor?: string }) {
      const s = await loadSettings(db);
      return visits(db, { ...range(s, a.since, a.until), domain: a.domain, limit: a.limit, cursor: a.cursor });
    },
    async search(a: { query?: string; since?: string; until?: string; limit?: number; cursor?: string } & PostFilters) {
      const s = await loadSettings(db);
      const since = a.since ? parseInstant(a.since, s.home_tz) : null;
      if (a.since && since === null) throw new Error('since must be an ISO date or datetime');
      const until = a.until ? parseInstant(a.until, s.home_tz, true) : null;
      if (a.until && until === null) throw new Error('until must be an ISO date or datetime');
      return search(db, { query: a.query, since, until, ...filters(a), limit: a.limit, cursor: a.cursor });
    },
    async weekly_summary(a: { week?: string }) {
      const s = await loadSettings(db);
      const ws = resolveWeek(s, a.week, 'last');
      const panels = await computeWeek(db, s, ws);
      const stored = await getStoredSummary(db, ws);
      return {
        week_start: ws,
        complete: panels.complete,
        narrative: stored?.narrative ?? null,
        reflection_question: stored?.question ?? null,
        narrative_note: stored?.narrative_note ?? (panels.complete ? null : 'The week is still in progress; the narrative is written on Monday.'),
        panels: { ...panels, topic_totals: undefined },
      };
    },
    async goal_progress(a: { week?: string }) {
      const s = await loadSettings(db);
      const ws = resolveWeek(s, a.week, 'current');
      const p = await computeWeek(db, s, ws);
      return {
        week_start: ws,
        complete: p.complete,
        days_elapsed: p.days_elapsed,
        targets: shownTargets(p),
        valued_minutes: Math.round(p.goals.valued_ms / 60000),
        low_value_minutes: Math.round(p.goals.low_ms / 60000),
        untagged_minutes: Math.round(p.goals.untagged_ms / 60000),
        valued_feed_items: p.goals.valued_items,
        low_value_feed_items: p.goals.low_items,
        topics: p.goals.topics.map((t) => ({ ...t, minutes: Math.round(t.ms / 60000), baseline_minutes: t.baseline_ms === null ? null : Math.round(t.baseline_ms / 60000) })),
        baseline: p.baseline,
      };
    },
    async daily_aggregates(a: { since: string; until: string }) {
      const s = await loadSettings(db);
      return { days: await dailyAggregates(db, s, a.since, a.until) };
    },
  };
}
