/** Small experiments: a change tried for seven days, compared with the seven days before. Measured, never enforced. */
import { VISIT_SELECT, type VisitRow, computeChecks } from './panels';
import type { Settings } from './settings';
import { addDays, dayStart, isDay, localDay } from './time';

export const EXPERIMENT_DAYS = 7;
/** How far back and ahead an experiment may start, in days from today. */
export const START_BACK = 60;
export const START_AHEAD = 30;
/** The most experiments kept at once: each one is worked out again every time the page is opened. */
export const MAX_EXPERIMENTS = 20;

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

/** The days an experiment may start on today, earliest and latest. */
export function startRange(settings: Settings, now = Date.now()): { min: string; max: string } {
  const today = localDay(now, settings.home_tz);
  return { min: addDays(today, -START_BACK), max: addDays(today, START_AHEAD) };
}

const sayDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** A site as typed (address, port, path and all) cut down to its host; '' for nothing typed, null if it isn't one. */
export function siteFromInput(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return '';
  const host = v
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/^.*@/, '')
    .replace(/:\d*$/, '')
    .replace(/\.$/, '')
    .replace(/^www\./, '');
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

export type Created = { ok: true } | { ok: false; field: 'name' | 'start_day' | 'site' | null; message: string };

/** Stores an experiment, or says in plain words which field is wrong and why. */
export async function createExperiment(db: D1Database, settings: Settings, a: { name?: unknown; site?: unknown; start_day?: unknown }, now = Date.now()): Promise<Created> {
  const name = typeof a.name === 'string' ? a.name.trim().replace(/\s+/g, ' ').slice(0, 140) : '';
  if (!name) return { ok: false, field: 'name', message: 'Say what you will try for the week.' };
  const { min, max } = startRange(settings, now);
  if (typeof a.start_day !== 'string' || !isDay(a.start_day)) return { ok: false, field: 'start_day', message: 'Pick the day it starts.' };
  if (a.start_day < min || a.start_day > max) return { ok: false, field: 'start_day', message: `The start day has to be between ${sayDay(min)} and ${sayDay(max)}.` };
  const site = siteFromInput(a.site);
  if (site === null) return { ok: false, field: 'site', message: 'The site to watch doesn’t look like a web address. Use one like example.com, or leave it empty.' };
  const have = await db.prepare('SELECT count(*) AS n FROM experiment').first<{ n: number }>();
  if ((have?.n ?? 0) >= MAX_EXPERIMENTS) return { ok: false, field: null, message: `You have ${MAX_EXPERIMENTS} experiments, which is the most this page keeps. Remove one you no longer need, then start this one.` };
  await db.prepare('INSERT INTO experiment (id, name, site, start_day, created_at) VALUES (?, ?, ?, ?, ?)').bind(crypto.randomUUID(), name, site || null, a.start_day, now).run();
  return { ok: true };
}

const ORDER = { running: 0, planned: 1, done: 2 } as const;

/** Every experiment: the running ones first, then the planned ones (soonest first), then the finished ones (latest first). */
export async function experiments(db: D1Database, settings: Settings, now = Date.now()): Promise<ExperimentResult[]> {
  const { results } = await db.prepare('SELECT id, name, site, start_day, created_at FROM experiment ORDER BY start_day DESC, created_at DESC LIMIT 200').all<Experiment>();
  if (!results.length) return [];
  const tz = settings.home_tz;
  const today = localDay(now, tz);
  const first = await db.prepare('SELECT min(started_at) AS t FROM visit').first<{ t: number | null }>();
  const all = await Promise.all(
    results.map(async (x) => {
      let days = 0;
      while (days < EXPERIMENT_DAYS && addDays(x.start_day, days) < today) days++;
      const state = today < x.start_day ? 'planned' : days >= EXPERIMENT_DAYS ? 'done' : 'running';
      if (!days) return { ...x, state, days, before: null, during: null } as ExperimentResult;
      // The same weekdays on both sides: day 1 of the experiment against the day a week earlier.
      const beforeDay = addDays(x.start_day, -EXPERIMENT_DAYS);
      // Only whole days count: the day recording began is a part day, so "before" needs recording to have begun earlier.
      const recorded = first?.t != null && localDay(first.t, tz) < beforeDay;
      const { results: v } = await db
        .prepare(`${VISIT_SELECT} WHERE v.started_at >= ? AND v.started_at < ? ORDER BY v.started_at`)
        .bind(dayStart(recorded ? beforeDay : x.start_day, tz), dayStart(addDays(x.start_day, days), tz))
        .all<VisitRow>();
      const side = (from: string): Side => {
        const [a, b] = [dayStart(from, tz), dayStart(addDays(from, days), tz)];
        const rows = v.filter((r) => r.started_at >= a && r.started_at < b);
        const per = (list: VisitRow[]) => list.reduce((n, r) => n + r.engaged_ms, 0) / days;
        return {
          minutes: per(rows),
          // Served as the Week page counts it: a blocked redirect was a feed's doing too.
          served: per(rows.filter((r) => r.arrival === 'served' || r.arrival === 'redirect_blocked')),
          checks: computeChecks(rows, settings.thresholds.check_gap_ms).length / days,
          site: x.site ? per(rows.filter((r) => r.domain === x.site || r.domain.endsWith(`.${x.site}`))) : null,
        };
      };
      return { ...x, state, days, before: recorded ? side(beforeDay) : null, during: side(x.start_day) } as ExperimentResult;
    })
  );
  // Stable: within a state the query's order (latest start first) holds, except planned ones, soonest first.
  return all
    .map((x, i) => ({ x, i }))
    .sort((a, b) => ORDER[a.x.state] - ORDER[b.x.state] || (a.x.state === 'planned' ? (a.x.start_day < b.x.start_day ? -1 : a.x.start_day > b.x.start_day ? 1 : 0) : 0) || a.i - b.i)
    .map((r) => r.x);
}
