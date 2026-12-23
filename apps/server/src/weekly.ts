/** Monday summary: panels → Opus narrative → email (PRD §10, sequence in §10.3). */
import { type AiClient, generateNarrative } from './ai';
import { sendEmail } from './email';
import type { Env } from './env';
import { type WeekPanels, computeWeek, narrativeFacts, shownTargets } from './panels';
import { NON_SOURCE_PLATFORMS, type Settings, platformName } from './settings';
import { markMentioned } from './shelf';
import { addDays, formatClock, formatMinutes, weekStartOf } from './time';
import { bookmarks } from './queries';
import { escapeHtml } from './util';
import { worthPicks } from './worth';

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
    { label: 'Feed posts seen', value: `${int(p.headline.impressions)} (${int(p.headline.unique_items)} unique)`, baseline: b ? total(int((b.impressions ?? 0) * frac)) : null },
    { label: 'Checks a day', value: round1(p.headline.checks_per_day), baseline: b ? rate(round1(b.checks_per_day ?? 0)) : null },
    { label: 'Article time read in full', value: pct(p.headline.read_share), baseline: b ? rate(pct(b.read_share)) : null },
    { label: 'Reading you chose', value: pct(p.headline.chosen_share), baseline: b ? rate(pct(b.chosen_share)) : null },
    { label: 'Long reads finished', value: int(p.headline.long_reads_finished), baseline: b ? total(round1((b.long_reads_finished ?? 0) * frac)) : null },
    { label: 'Sources', value: int(p.headline.distinct_sources), baseline: b ? (partial ? `full-week baseline ${Math.round(b.distinct_sources ?? 0)}` : rate(String(Math.round(b.distinct_sources ?? 0)))) : null },
    { label: 'Time on two or more devices at once', value: formatMinutes(p.headline.overlap_ms), baseline: b ? total(formatMinutes((b.overlap_ms ?? 0) * frac)) : null },
  ];
}

export function baselineSentence(p: WeekPanels): string {
  if (!p.baseline.weeks) return 'Baseline building: this is your first recorded week, so there is nothing to compare with yet.';
  if (p.baseline.building) return `Baseline building: compared with the ${p.baseline.weeks} earlier week${p.baseline.weeks === 1 ? '' : 's'} on record (a full baseline is 4 weeks).`;
  return 'Compared with your own average over the previous 4 weeks.';
}

export interface WeeklyExtras {
  /** Unanswered "was it worth it?" questions about the week. */
  worth: number;
  /** The oldest saved posts you never opened and the email has not named before. */
  unopened: { who: string; text: string; url: string | null; platform: string; id: string }[];
}

/** Who a saved post is by, as the email names it: the account, or the site where the poster isn't the source (Hacker News). */
const savedBy = (platform: string, author: string | null) =>
  !author || NON_SOURCE_PLATFORMS.includes(platform) ? platformName(platform) : platform === 'x' || platform === 'instagram' ? `@${author.replace(/^@/, '')}` : author;

export async function weeklyExtras(db: D1Database, settings: Settings, weekStart: string): Promise<WeeklyExtras> {
  const picks = await worthPicks(db, settings, weekStart);
  const { bookmarks: saved } = await bookmarks(db, { show: 'unopened', unmentioned: true, oldest: true, limit: 3 });
  const short = (s: string) => (s.length > 120 ? `${s.slice(0, 110).trimEnd()}…` : s);
  return {
    worth: picks.filter((p) => p.worth === null).length,
    unopened: saved.map((b) => ({ who: savedBy(b.platform, b.author), text: short(b.text ?? ''), url: b.url, platform: b.platform, id: b.platform_item_id })),
  };
}

export function renderWeeklyEmail(
  origin: string,
  p: WeekPanels,
  narrative: { narrative: string | null; question: string | null; note: string | null },
  extras: WeeklyExtras = { worth: 0, unopened: [] }
): { subject: string; text: string; html: string } {
  const base = origin.replace(/\/$/, '');
  const range = `${fmtDay(p.days[0]!)} – ${fmtDay(p.days[6]!)}`;
  const link = `${base}/app?week=${p.week_start}`;
  const rows = headlineRows(p);
  const goals = shownTargets(p).map((t) => {
    // Same words as the dashboard: "42 min a day, met on 2 of 7 days · off target".
    const UNIT: Record<string, string> = { 'min/day': 'min a day', 'checks/day': 'checks a day' };
    const actual =
      t.actual === null
        ? 'not enough data yet'
        : t.unit === 'share'
          ? pct(t.actual)
          : UNIT[t.unit]
            ? `${t.unit === 'min/day' ? Math.round(t.actual) : Math.round(t.actual * 10) / 10} ${UNIT[t.unit]}`
            : `${t.actual} ${t.unit}`;
    const days = t.days_met !== undefined ? `met on ${t.days_met} of ${t.days} days` : '';
    const shown = days && /early/.test(t.unit) ? days : `${actual}${days ? `, ${days}` : ''}`;
    const verdict = t.met === true ? ' · on target' : t.met === false ? ' · off target' : '';
    return `${t.label}: ${shown}${verdict}`;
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
    ...(extras.worth ? [`Was it worth it? ${extras.worth} quick question${extras.worth === 1 ? '' : 's'}: ${link}#worth`, ''] : []),
    ...(extras.unopened.length ? ['Saved, never opened', ...extras.unopened.map((b) => `- ${b.who}${b.text ? `: ${b.text}` : ''}${b.url ? ` ${b.url}` : ''}`), `Read them or let them go: ${base}/app/bookmarks?sort=oldest`, ''] : []),
    `See the whole week: ${link}`,
  ].join('\n');

  // Styled like the dashboard's "Attention Facts" label: white paper, black ink, square corners, no colour (colour
  // means a kind of content, and this email has none). Inline styles and tables only; web fonts rarely load in mail,
  // so the fallbacks (Georgia, Arial) have to carry it on their own.
  const sans = `font-family:'Archivo',Arial,Helvetica,sans-serif`;
  const serif = `font-family:'Source Serif 4',Georgia,'Times New Roman',serif`;
  const [total, ...rest] = rows;
  const hasUsual = rows.some((r) => r.baseline);
  // The column header carries "Usual" / "Usual by day N", so each cell shows just the figure. A row whose comparison
  // can't be scaled ("full-week baseline 61") keeps its own words.
  const usualHead = !p.complete && p.days_elapsed > 0 && p.days_elapsed < 7 ? `Usual by day ${p.days_elapsed}` : 'Usual';
  const usual = (s: string) => s.replace(/^(baseline|usual by day \d+:) /, '');
  const totalUsual = total?.baseline ? (usual(total.baseline) === total.baseline ? total.baseline : `${usualHead}: ${usual(total.baseline)}`) : null;
  const days = p.complete ? '7 of 7 days' : p.days_elapsed >= 7 ? 'Last day of the week' : `${p.days_elapsed} of 7 days so far`;
  const cell = `padding:4px 0;border-top:1px solid #000000;font-size:15px;line-height:1.35;vertical-align:baseline`;
  const rowHtml = rest
    .map(
      (r) => `<tr><td style="${cell};word-break:break-word"><b style="font-weight:800">${escapeHtml(r.label)}</b> ${escapeHtml(r.value)}</td>${hasUsual ? `<td align="right" style="${cell};padding-left:12px;text-align:right;font-weight:800${r.baseline && usual(r.baseline) === r.baseline ? '' : ';white-space:nowrap'}">${r.baseline ? escapeHtml(usual(r.baseline)) : ''}</td>` : ''}</tr>`
    )
    .join('');
  const span = hasUsual ? ' colspan="2"' : '';
  const label = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;width:100%;border:1.5px solid #000000;background:#ffffff;margin:0 0 16px"><tr><td style="padding:2px 8px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%;color:#000000;${sans};font-variant-numeric:tabular-nums">
<tr><td${span} style="padding:0 0 2px;font-size:32px;line-height:1.05;font-weight:900;letter-spacing:-0.5px">Attention Facts</td></tr>
<tr><td${span} style="padding:2px 0 5px;border-top:1px solid #000000;border-bottom:10px solid #000000;font-size:15px;line-height:1.35">${escapeHtml(days)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%"><tr><td style="font-size:17px;font-weight:800">Serving size</td><td align="right" style="text-align:right;font-size:17px;font-weight:800;white-space:nowrap">1 week</td></tr></table></td></tr>
${total ? `<tr><td${span} style="padding:4px 0 3px;border-bottom:5px solid #000000"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;width:100%"><tr><td style="vertical-align:bottom;font-size:20px;line-height:1.1;font-weight:900"><span style="display:block;font-size:12px;font-weight:700;margin-bottom:2px">Amount this serving</span>${escapeHtml(total.label)}</td><td align="right" style="vertical-align:bottom;text-align:right;font-size:26px;line-height:1.05;font-weight:900;padding-left:8px;white-space:nowrap">${escapeHtml(total.value)}</td></tr>${totalUsual ? `<tr><td colspan="2" align="right" style="text-align:right;font-size:13px;font-weight:700;padding-top:2px">${escapeHtml(totalUsual)}</td></tr>` : ''}</table></td></tr>` : ''}
${hasUsual ? `<tr><td style="padding:3px 0;font-size:13px;line-height:1.3"></td><td align="right" style="padding:3px 0;text-align:right;font-size:13px;line-height:1.3;font-weight:800;white-space:nowrap">${escapeHtml(usualHead)}</td></tr>` : ''}
${rowHtml}
<tr><td${span} style="padding:4px 0 0;border-top:10px solid #000000;font-size:12px;line-height:1.4">${escapeHtml(baselineSentence(p))}${coverageLine ? ` ${escapeHtml(coverageLine)}` : ''}</td></tr>
</table></td></tr></table>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>Your week</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#000000" bgcolor="#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;background:#ffffff"><tr><td align="center" style="padding:24px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;color:#000000;${sans};font-size:15px;line-height:1.5;text-align:left"><tr><td>
<p style="margin:0 0 6px;font-size:14px;line-height:1.3;font-weight:900">Rot Report</p>
<h1 style="margin:0 0 16px;padding:0 0 8px;border-bottom:1.5px solid #000000;font-size:26px;line-height:1.15;font-weight:900;color:#000000">Your week, <span style="white-space:nowrap">${escapeHtml(range)}</span></h1>
${narrative.narrative ? `<p style="margin:0 0 16px;${serif};font-size:20px;line-height:1.4;color:#000000">${escapeHtml(narrative.narrative)}</p>` : ''}
${narrative.note ? `<p style="margin:0 0 16px;font-size:14px;color:#454545">${escapeHtml(narrative.note)}</p>` : ''}
${label}
${firstCheck ? `<p style="margin:0 0 16px;font-size:15px">${escapeHtml(firstCheck)}</p>` : ''}
${narrative.question ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:0 0 20px"><tr><td style="padding:10px 0 0;border-top:1.5px solid #000000"><p style="margin:0 0 4px;font-size:14px;line-height:1.3;font-weight:700;color:#454545">A question for the week</p><p style="margin:0;font-size:18px;line-height:1.4;font-weight:700">${escapeHtml(narrative.question)}</p></td></tr></table>` : ''}
${goals.length ? `<h2 style="margin:20px 0 0;padding:10px 0 4px;border-top:1.5px solid #000000;font-size:20px;line-height:1.2;font-weight:900;color:#000000">Goals</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 16px">${goals.map((g) => `<tr><td style="padding:6px 0;border-bottom:1px solid #d4d4d4;font-size:15px;line-height:1.4;word-break:break-word">${escapeHtml(g)}</td></tr>`).join('')}</table>` : ''}
${extras.unopened.length ? `<h2 style="margin:20px 0 0;padding:10px 0 4px;border-top:1.5px solid #000000;font-size:20px;line-height:1.2;font-weight:900;color:#000000">Saved, never opened</h2><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:0 0 8px">${extras.unopened.map((b) => `<tr><td style="padding:6px 0;border-bottom:1px solid #d4d4d4;font-size:15px;line-height:1.4;word-break:break-word"><b>${b.url ? `<a href="${escapeHtml(b.url)}" style="color:#000000">${escapeHtml(b.who)}</a>` : escapeHtml(b.who)}</b> ${escapeHtml(b.text)}</td></tr>`).join('')}</table><p style="margin:0 0 16px;font-size:14px"><a href="${escapeHtml(`${base}/app/bookmarks?sort=oldest`)}" style="color:#000000">Read them or let them go</a></p>` : ''}
${extras.worth ? `<p style="margin:20px 0 0;font-size:17px;font-weight:700"><a href="${escapeHtml(`${link}#worth`)}" style="color:#000000">Was it worth it?</a> <span style="font-weight:400">${extras.worth} quick question${extras.worth === 1 ? '' : 's'} about your week.</span></p>` : ''}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0"><tr><td bgcolor="#000000" style="background:#000000"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;font-size:15px;line-height:20px;font-weight:800;color:#ffffff;background:#000000;text-decoration:none;${sans}">See the whole week</a></td></tr></table>
<p style="margin:0;padding:12px 0 0;border-top:1px solid #d4d4d4;color:#454545;font-size:12px;line-height:1.5">Sent by your own Rot Report server. Nothing in this email tracks whether you opened it.</p>
</td></tr></table>
</td></tr></table></body></html>`;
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
    const extras = await weeklyExtras(db, settings, weekStart);
    await sendEmail(env, renderWeeklyEmail(env.PUBLIC_ORIGIN, panels, narrative, extras));
    await db.prepare('UPDATE weekly_summary SET email_sent_at = ? WHERE week_start = ?').bind(now, weekStart).run();
    // Named once: next week's email moves on to the next ones.
    await markMentioned(db, extras.unopened, now);
    return { status: 'sent', week_start: weekStart };
  } catch (e) {
    return { status: 'error', week_start: weekStart, error: e instanceof Error ? e.message : String(e) };
  }
}
