/** Small experiments: a change tried for seven days, compared with the seven days before. Measured, never enforced. */
import { VISIT_SELECT, type VisitRow, computeChecks } from './panels';
import type { Settings } from './settings';
import { addDays, dayStart, isDay, localDay } from './time';

export const EXPERIMENT_DAYS = 7;
export interface Experiment {
  id: string;
  name: string;
  site: string | null;
  start_day: string;
  created_at: number;
}
export interface Side {
  minutes: number;
  served: number;
  checks: number;
  site: number | null;
}
export interface ExperimentResult extends Experiment {
  state: 'planned' | 'running' | 'done';
  /** Whole days finished so far, 0–7; both sides use this many days. */
  days: number;
  before: Side | null;
  during: Side | null;
}

export async function createExperiment(db: D1Database, a: { name?: unknown; site?: unknown; start_day?: unknown }, now = Date.now()): Promise<boolean> {
  const name = typeof a.name === 'string' ? a.name.trim().replace(/\s+/g, ' ').slice(0, 140) : '';
  if (!name || typeof a.start_day !== 'string' || !isDay(a.start_day)) return false;
  const raw = typeof a.site === 'string' ? a.site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '') : '';
  if (raw && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(raw)) return false;
  await db.prepare('INSERT INTO experiment (id, name, site, start_day, created_at) VALUES (?, ?, ?, ?, ?)').bind(crypto.randomUUID(), name, raw || null, a.start_day, now).run();
  return true;
}

export async function experiments(db: D1Database, settings: Settings, now = Date.now()): Promise<ExperimentResult[]> {
  const { results } = await db.prepare('SELECT id, name, site, start_day, created_at FROM experiment ORDER BY start_day DESC, created_at DESC LIMIT 12').all<Experiment>();
  if (!results.length) return [];
  const tz = settings.home_tz;
  const today = localDay(now, tz);
  const first = await db.prepare('SELECT min(started_at) AS t FROM visit').first<{ t: number | null }>();
  return Promise.all(
    results.map(async (x) => {
      let days = 0;
      while (days < EXPERIMENT_DAYS && addDays(x.start_day, days) < today) days++;
      const state = today < x.start_day ? 'planned' : days >= EXPERIMENT_DAYS ? 'done' : 'running';
      if (!days) return { ...x, state, days, before: null, during: null };
      // The same weekdays on both sides: day 1 of the experiment against the day a week earlier.
      const side = async (from: string): Promise<Side> => {
        const { results: v } = await db
          .prepare(`${VISIT_SELECT} WHERE v.started_at >= ? AND v.started_at < ? ORDER BY v.started_at`)
          .bind(dayStart(from, tz), dayStart(addDays(from, days), tz))
          .all<VisitRow>();
        const per = (rows: VisitRow[]) => rows.reduce((a, r) => a + r.engaged_ms, 0) / days;
        return {
          minutes: per(v),
          served: per(v.filter((r) => r.arrival === 'served')),
          checks: computeChecks(v, settings.thresholds.check_gap_ms).length / days,
          site: x.site ? per(v.filter((r) => r.domain === x.site || r.domain.endsWith(`.${x.site}`))) : null,
        };
      };
      const beforeDay = addDays(x.start_day, -EXPERIMENT_DAYS);
      const recorded = first?.t != null && localDay(first.t, tz) <= beforeDay;
      const [before, during] = await Promise.all([recorded ? side(beforeDay) : null, side(x.start_day)]);
      return { ...x, state, days, before, during } as ExperimentResult;
    })
  );
}
