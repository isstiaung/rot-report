/**
 * Cron Triggers are UTC; the home time zone is applied here (D-10).
 * - every 15 min: close stale visits, label new domains by rule/list, poll running batches (retry errored once).
 * - hourly: nightly label submit (local label_hour), daily aggregates + canary (local daily_hour),
 *   weekly summary + email first (Monday from local email_hour, waiting up to email_wait_hours for a running batch;
 *   catching up later in the week if Monday failed), backup last. Each job is isolated from the others' failures.
 */
import { pollBatches, submitLabelBatch } from './ai';
import { computeAggregatesForDay, runCanary } from './daily';
import type { Env } from './env';
import { applyRulesAndLists } from './labels';
import { loadSettings } from './settings';
import { addDays, localDay, localParts, weekStartOf } from './time';
import { runWeeklySummary } from './weekly';
import { runBackup } from './backup';

export const CRON_FREQUENT = '*/15 * * * *';
export const CRON_HOURLY = '7 * * * *';

/** Runs `fn` at most once per (job, period). `fn` returns done=false to be retried on the next tick. */
export async function runOnce(db: D1Database, job: string, period: string, now: number, fn: () => Promise<{ done: boolean; result: unknown }>) {
  const row = await db.prepare('SELECT started_at, finished_at FROM job_run WHERE job = ? AND period = ?').bind(job, period).first<{ started_at: number; finished_at: number | null }>();
  if (row?.finished_at) return { skipped: 'done' as const };
  if (row && now - row.started_at < 20 * 60_000) return { skipped: 'running' as const };
  await db
    .prepare('INSERT INTO job_run (job, period, started_at) VALUES (?, ?, ?) ON CONFLICT(job, period) DO UPDATE SET started_at = excluded.started_at')
    .bind(job, period, now)
    .run();
  let out: { done: boolean; result: unknown };
  try {
    out = await fn();
  } catch (e) {
    out = { done: false, result: { error: e instanceof Error ? e.message : String(e) } };
  }
  await db
    .prepare('UPDATE job_run SET finished_at = ?, result = ?, started_at = CASE WHEN ? THEN started_at ELSE 0 END WHERE job = ? AND period = ?')
    .bind(out.done ? Date.now() : null, JSON.stringify(out.result).slice(0, 2000), out.done ? 1 : 0, job, period)
    .run();
  return out;
}

export async function runFrequent(env: Env, now = Date.now()) {
  const db = env.DB;
  const settings = await loadSettings(db);
  // The server closes visits with no heartbeat for visit_close_ms (PRD §6.2).
  await db
    .prepare('UPDATE visit SET ended_at = last_heartbeat_at WHERE ended_at IS NULL AND last_heartbeat_at < ?')
    .bind(now - settings.thresholds.visit_close_ms)
    .run();
  await db.prepare('DELETE FROM pairing_code WHERE expires_at < ?').bind(now - 86_400_000).run();
  const { results } = await db
    .prepare(`SELECT DISTINCT domain FROM visit WHERE domain NOT IN (SELECT target FROM label WHERE target_type = 'domain') LIMIT 2000`)
    .all<{ domain: string }>();
  if (results.length) await applyRulesAndLists(db, settings, results.map((r) => r.domain), now);
  return { poll: await pollBatches(env, settings, { now }) };
}

export async function runHourly(env: Env, now = Date.now()) {
  const db = env.DB;
  const settings = await loadSettings(db);
  const tz = settings.home_tz;
  const local = localParts(now, tz);
  const today = localDay(now, tz);
  const out: Record<string, unknown> = {};
  // Each job is isolated: one that throws (or runs out of subrequests) never stops the others.
  const job = async (name: string, fn: () => Promise<unknown>) => {
    try {
      out[name] = await fn();
    } catch (e) {
      out[name] = { error: e instanceof Error ? e.message : String(e) };
    }
  };

  // The weekly email first: it is the one people notice missing. Monday from email_hour; if Monday was missed
  // (an error, a long wait for labels), it catches up on any later day of the week without waiting.
  const monday = local.weekday === 1 && local.hour >= settings.schedule.email_hour;
  if (monday || local.weekday > 1) {
    const week = addDays(weekStartOf(now, tz), -7);
    const waitedEnough = local.weekday > 1 || local.hour >= settings.schedule.email_hour + settings.schedule.email_wait_hours;
    await job('weekly', () =>
      runOnce(db, 'weekly', week, now, async () => {
        const r = await runWeeklySummary(env, settings, { now, waitedEnough });
        return { done: r.status !== 'waiting_for_labels' && r.status !== 'error', result: r };
      })
    );
  }
  if (local.hour >= settings.schedule.label_hour) {
    await job('label', () =>
      runOnce(db, 'label_submit', today, now, async () => {
        const r = await submitLabelBatch(env, settings, { now });
        return { done: r.status !== 'error', result: r }; // a failed submit is retried next hour
      })
    );
  }
  if (local.hour >= settings.schedule.daily_hour) {
    await job('daily', () =>
      runOnce(db, 'daily', today, now, async () => {
        const yesterday = addDays(today, -1);
        for (const d of [addDays(today, -2), yesterday]) await computeAggregatesForDay(db, settings, d, now);
        const findings = await runCanary(env, settings, yesterday, now);
        return { done: true, result: { canary: findings } };
      })
    );
  }
  // The backup last: it is the heaviest job.
  if (env.BACKUPS && local.hour >= settings.schedule.daily_hour) {
    await job('backup', () => runOnce(db, 'backup', weekStartOf(now, tz), now, async () => ({ done: true, result: await runBackup(env, now) })));
  }
  return out;
}

export async function runScheduled(cron: string, env: Env, now = Date.now()) {
  if (cron === CRON_FREQUENT) return runFrequent(env, now);
  return runHourly(env, now);
}
