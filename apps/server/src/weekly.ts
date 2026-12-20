/** Monday summary: panels → Opus narrative → email (PRD §10, sequence in §10.3). */
import { type AiClient, generateNarrative } from './ai';
import { sendEmail } from './email';
import type { Env } from './env';
import { type WeekPanels, computeWeek, narrativeFacts, shownTargets } from './panels';
import type { Settings } from './settings';
import { addDays, formatClock, formatMinutes, weekStartOf } from './time';
import { escapeHtml } from './util';

export interface StoredSummary {
  week_start: string;
  panels: WeekPanels;
  narrative: string | null;
  question: string | null;
  narrative_model: string | null;
  narrative_note: string | null;
  email_sent_at: number | null;
}

export async function getStoredSummary(db: D1Database, weekStart: string): Promise<StoredSummary | null> {
  const row = await db
    .prepare('SELECT week_start, panels, narrative, question, narrative_model, narrative_note, email_sent_at FROM weekly_summary WHERE week_start = ?')
    .bind(weekStart)
    .first<Omit<StoredSummary, 'panels'> & { panels: string }>();
  if (!row) return null;
  return { ...row, panels: JSON.parse(row.panels) as WeekPanels };
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? 'n/a' : `${Math.round(x * 100)}%`);
const fmtDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

/**
 * Headline tiles. `baseline` is the full comparison text. Mid-week, running totals (time, items, long reads, overlap)
 * are compared with the baseline scaled to the same point in the week ("usual by day 4"); rates and shares compare
 * as they are; distinct sources can't be scaled, so they show the full-week figure and say so.
 */
export function headlineRows(p: WeekPanels): { label: string; value: string; baseline: string | null }[] {
  const b = p.baseline.headline;
  const round1 = (x: number) => (Math.round(x * 10) / 10).toString();
  const int = (x: number) => Math.round(x).toLocaleString('en-IN');
  const partial = !p.complete && p.days_elapsed > 0 && p.days_elapsed < 7;
  const frac = partial ? p.days_elapsed / 7 : 1;
  const total = (s: string) => (partial ? `usual by day ${p.days_elapsed}: ${s}` : `baseline ${s}`);
  const rate = (s: string) => `baseline ${s}`;
  return [
    { label: 'Engaged time', value: formatMinutes(p.headline.engaged_ms), baseline: b ? total(formatMinutes((b.engaged_ms ?? 0) * frac)) : null },
    { label: 'Feed items seen', value: `${int(p.headline.impressions)} (${int(p.headline.unique_items)} unique)`, baseline: b ? total(int((b.impressions ?? 0) * frac)) : null },
    { label: 'Checks a day', value: round1(p.headline.checks_per_day), baseline: b ? rate(round1(b.checks_per_day ?? 0)) : null },
    { label: 'Article time read in full', value: pct(p.headline.read_share), baseline: b ? rate(pct(b.read_share)) : null },
    { label: 'Reading you chose', value: pct(p.headline.chosen_share), baseline: b ? rate(pct(b.chosen_share)) : null },
    { label: 'Long reads finished', value: int(p.headline.long_reads_finished), baseline: b ? total(round1((b.long_reads_finished ?? 0) * frac)) : null },
    { label: 'Distinct sources', value: int(p.headline.distinct_sources), baseline: b ? (partial ? `full-week baseline ${Math.round(b.distinct_sources ?? 0)}` : rate(String(Math.round(b.distinct_sources ?? 0)))) : null },
    { label: 'Time on two or more devices at once', value: formatMinutes(p.headline.overlap_ms), baseline: b ? total(formatMinutes((b.overlap_ms ?? 0) * frac)) : null },
  ];
}

export function baselineSentence(p: WeekPanels): string {
  if (!p.baseline.weeks) return 'Baseline building: this is your first recorded week, so there is nothing to compare with yet.';
  if (p.baseline.building) return `Baseline building: compared with the ${p.baseline.weeks} earlier week${p.baseline.weeks === 1 ? '' : 's'} on record (a full baseline is 4 weeks).`;
  return 'Compared with your own average over the previous 4 weeks.';
}

export function renderWeeklyEmail(
  origin: string,
  p: WeekPanels,
  narrative: { narrative: string | null; question: string | null; note: string | null }
): { subject: string; text: string; html: string } {
  const base = origin.replace(/\/$/, '');
  const range = `${fmtDay(p.days[0]!)} – ${fmtDay(p.days[6]!)}`;
  const link = `${base}/app?week=${p.week_start}`;
  const rows = headlineRows(p);
  const goals = shownTargets(p).map((t) => {
    const actual =
      t.actual === null ? 'not enough data yet' : t.unit === 'share' ? pct(t.actual) : `${t.actual} ${t.unit}`;
    return `${t.label}: ${actual}${t.days_met !== undefined ? ` (${t.days_met} of ${t.days} days)` : ''}`;
  });
  const coverage = p.intake.coverage.share;
  const coverageLine = coverage !== null && coverage < 0.95 ? `Categories known for ${pct(coverage)} of engaged time.` : null;
  const firstCheck = p.checking.first_check_median_min !== null ? `Typical first check: ${formatClock(p.checking.first_check_median_min)}.` : null;

  const text = [
    `Your week, ${range}`,
    '',
    baselineSentence(p),
    '',
    ...rows.map((r) => `${r.label}: ${r.value}${r.baseline ? `  (${r.baseline})` : ''}`),
    ...(firstCheck ? [firstCheck] : []),
    ...(coverageLine ? [coverageLine] : []),
    '',
    ...(narrative.narrative ? [narrative.narrative, ''] : []),
    ...(narrative.note ? [narrative.note, ''] : []),
    ...(narrative.question ? ['A question for the week:', narrative.question, ''] : []),
    ...(goals.length ? ['Goals', ...goals.map((g) => `- ${g}`), ''] : []),
    `See the whole week: ${link}`,
  ].join('\n');

  const rowHtml = rows
    .map(
      (r) => `<tr><td style="padding:6px 12px;color:#465247">${escapeHtml(r.label)}</td><td style="padding:6px 12px 6px 0;font-weight:600">${escapeHtml(r.value)}</td><td style="padding:6px 12px 6px 0;color:#5c685d;font-size:13px">${r.baseline ? escapeHtml(r.baseline) : ''}</td></tr>`
    )
    .join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>Your week</title></head>
<body style="margin:0;background:#e1e7d6"><div style="font:15px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;color:#17201a;max-width:38rem;margin:0 auto;padding:24px 16px">
<p style="margin:0 0 4px;color:#5c685d;font-size:13px;letter-spacing:.04em;text-transform:uppercase">Rot Report</p>
<h1 style="margin:0 0 12px;font-size:22px">Your week, ${escapeHtml(range)}</h1>
<p style="margin:0 0 16px;color:#465247;font-size:14px">${escapeHtml(baselineSentence(p))}</p>
${narrative.narrative ? `<p style="margin:0 0 16px">${escapeHtml(narrative.narrative)}</p>` : ''}
${narrative.note ? `<p style="margin:0 0 16px;color:#465247;font-size:14px">${escapeHtml(narrative.note)}</p>` : ''}
${narrative.question ? `<div style="margin:0 0 20px;padding:12px 16px;background:#f8faf3;border-left:4px solid #23489c;border-radius:6px"><div style="font-size:13px;color:#5c685d">A question for the week</div><div style="font-size:17px">${escapeHtml(narrative.question)}</div></div>` : ''}
<table role="presentation" style="border-collapse:collapse;width:100%;background:#f8faf3;border-radius:8px;padding:8px 12px;margin:0 0 16px">${rowHtml}</table>
${firstCheck ? `<p style="margin:0 0 8px;font-size:14px">${escapeHtml(firstCheck)}</p>` : ''}
${coverageLine ? `<p style="margin:0 0 8px;font-size:14px;color:#465247">${escapeHtml(coverageLine)}</p>` : ''}
${goals.length ? `<h2 style="font-size:16px;margin:20px 0 6px">Goals</h2><ul style="margin:0 0 16px;padding-left:20px">${goals.map((g) => `<li>${escapeHtml(g)}</li>`).join('')}</ul>` : ''}
<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:#23489c;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px">See the whole week</a></p>
<p style="color:#5c685d;font-size:12px">Sent by your own Rot Report server. Nothing in this email tracks whether you opened it.</p>
</div></body></html>`;
  return { subject: `Your week, ${range}`, text, html };
}

export interface WeeklyRunResult {
  status: 'sent' | 'already_sent' | 'waiting_for_labels' | 'email_off' | 'error' | 'computed';
  week_start: string;
  error?: string;
}

/**
 * The Monday job for the week that just ended. Waits (up to `email_wait_hours`) for a running label batch, then
 * computes panels, asks for the narrative once, stores it, and sends the email once.
 */
export async function runWeeklySummary(
  env: Env,
  settings: Settings,
  opts: { now?: number; client?: AiClient | null; force?: boolean; waitedEnough?: boolean } = {}
): Promise<WeeklyRunResult> {
  const now = opts.now ?? Date.now();
  const db = env.DB;
  const weekStart = addDays(weekStartOf(now, settings.home_tz), -7);
  const existing = await getStoredSummary(db, weekStart);
  if (existing?.email_sent_at && !opts.force) return { status: 'already_sent', week_start: weekStart };
  const running = await db.prepare(`SELECT count(*) AS n FROM ai_batch WHERE status = 'submitted'`).first<{ n: number }>();
  if ((running?.n ?? 0) > 0 && !opts.waitedEnough && !opts.force) return { status: 'waiting_for_labels', week_start: weekStart };

  const panels = await computeWeek(db, settings, weekStart, now);
  let narrative = { narrative: existing?.narrative ?? null, question: existing?.question ?? null, note: existing?.narrative_note ?? null, model: existing?.narrative_model ?? null };
  if (!narrative.narrative) {
    if (panels.has_data) {
      const r = await generateNarrative(env, settings, narrativeFacts(panels, settings), { client: opts.client, now, ref: `week:${weekStart}` });
      narrative = { narrative: r.narrative, question: r.question, note: r.note, model: r.model };
    } else {
      narrative = { narrative: null, question: null, note: 'Nothing was recorded this week.', model: null };
    }
    if ((running?.n ?? 0) > 0) narrative.note = [narrative.note, 'Some labels were still being computed, so classified shares are partial.'].filter(Boolean).join(' ');
    await db
      .prepare(
        `UPDATE weekly_summary SET narrative = ?, question = ?, narrative_model = ?, narrative_note = ? WHERE week_start = ?`
      )
      .bind(narrative.narrative, narrative.question, narrative.model, narrative.note, weekStart)
      .run();
  }
  if (!settings.schedule.email_enabled) return { status: 'email_off', week_start: weekStart };
  try {
    await sendEmail(env, renderWeeklyEmail(env.PUBLIC_ORIGIN, panels, narrative));
    await db.prepare('UPDATE weekly_summary SET email_sent_at = ? WHERE week_start = ?').bind(now, weekStart).run();
    return { status: 'sent', week_start: weekStart };
  } catch (e) {
    return { status: 'error', week_start: weekStart, error: e instanceof Error ? e.message : String(e) };
  }
}
