/**
 * Weekly panels (PRD §10.1, §10.2). Pure computations are exported for tests; `computeWeek` pulls one week from D1.
 * Every classified share carries its coverage (principle 3).
 */
import { ruleFor } from './labels';
import { NON_SOURCE_PLATFORMS, type Settings, type Target, isUserExcluded, textPolicyFor } from './settings';
import { addDays, localDay, localMinuteOfDay, localParts, weekBounds, weekStartOf } from './time';
import { median, sum } from './util';

export interface Coverage {
  known: number;
  total: number;
  share: number | null;
}
const cov = (known: number, total: number): Coverage => ({ known, total, share: total > 0 ? known / total : null });

// ------------------------------------------------------------------------------------------- inputs

export interface VisitRow {
  id: string;
  device_id: string;
  domain: string;
  url: string;
  page_type: string;
  arrival: string;
  surface: string | null;
  started_at: number;
  end_at: number;
  engaged_ms: number;
  read_state: string;
  word_count: number;
  published_ms: number | null;
  tz: string;
  local_day: string;
  category: string | null;
  quality: number | null;
  valued: number | null;
  topics: string | null;
}

export interface SpanRow {
  device_id: string;
  visit_id: string | null;
  started_at: number;
  ended_at: number;
  kind: string;
  tz: string;
}

export interface ItemAgg {
  by_arrival: { arrival: string; impressions: number; unique_items: number }[];
  unique_items: number;
  accounts: { account: string; impressions: number; dwell_ms: number; valued: number | null }[];
  topics: { topics: string | null; impressions: number; dwell_ms: number }[];
  labeled: number;
  seen: number;
  /** Items Quiet Feed hid, by filter id and kind. */
  blocked?: { filter: string; kind: string; items: number }[];
}

// ------------------------------------------------------------------------------------------- pure pieces

/** Overlap (D-4): clock time with focused spans from ≥2 devices active at once. Per-device totals are never reduced. */
export function computeOverlap(spans: SpanRow[], start: number, end: number) {
  const events: { t: number; d: number; device: string }[] = [];
  for (const s of spans) {
    if (s.kind !== 'focused') continue;
    const a = Math.max(s.started_at, start);
    const b = Math.min(s.ended_at, end);
    if (b <= a) continue;
    events.push({ t: a, d: 1, device: s.device_id }, { t: b, d: -1, device: s.device_id });
  }
  // Ends before starts at the same instant, so touching spans don't count as overlap.
  events.sort((x, y) => x.t - y.t || x.d - y.d);
  const active = new Map<string, number>();
  let total = 0;
  let peak = 0;
  const combos = new Map<string, number>();
  let prev = events[0]?.t ?? 0;
  for (const e of events) {
    const devices = [...active.entries()].filter(([, c]) => c > 0).map(([d]) => d);
    if (devices.length >= 2 && e.t > prev) {
      total += e.t - prev;
      const key = devices.sort().join('+');
      combos.set(key, (combos.get(key) ?? 0) + (e.t - prev));
    }
    prev = e.t;
    active.set(e.device, (active.get(e.device) ?? 0) + e.d);
    peak = Math.max(peak, [...active.values()].filter((c) => c > 0).length);
  }
  return {
    total_ms: total,
    peak_devices: peak,
    combos: [...combos.entries()].map(([k, ms]) => ({ devices: k.split('+'), ms })).sort((a, b) => b.ms - a.ms),
  };
}

export interface Session {
  device_id: string;
  start: number;
  end: number;
  tz: string;
  spans: SpanRow[];
}

/** Sessions: consecutive focused spans on one device with gaps under `gapMs`. Sessions never span devices. */
export function computeSessions(spans: SpanRow[], gapMs: number): Session[] {
  const byDevice = new Map<string, SpanRow[]>();
  for (const s of spans) {
    if (s.kind !== 'focused') continue;
    const list = byDevice.get(s.device_id) ?? [];
    list.push(s);
    byDevice.set(s.device_id, list);
  }
  const out: Session[] = [];
  for (const [device, list] of byDevice) {
    list.sort((a, b) => a.started_at - b.started_at);
    let cur: Session | null = null;
    for (const s of list) {
      if (cur && s.started_at - cur.end < gapMs) {
        cur.end = Math.max(cur.end, s.ended_at);
        cur.spans.push(s);
      } else {
        if (cur) out.push(cur);
        cur = { device_id: device, start: s.started_at, end: s.ended_at, tz: s.tz, spans: [s] };
      }
    }
    if (cur) out.push(cur);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Milliseconds of [start, end) that fall between local hours [fromHour, toHour) in `tz`. */
export function msInLocalWindow(start: number, end: number, tz: string, fromHour: number, toHour: number): number {
  if (end <= start || toHour === fromHour) return 0;
  // A window that wraps midnight (e.g. 23 → 5) is two windows.
  if (toHour < fromHour) return msInLocalWindow(start, end, tz, fromHour, 24) + msInLocalWindow(start, end, tz, 0, toHour);
  const m0 = localMinuteOfDay(start, tz) + localParts(start, tz).second / 60;
  const durMin = (end - start) / 60000;
  let total = 0;
  for (let k = -1; k <= Math.ceil(durMin / 1440) + 1; k++) {
    const a = k * 1440 + fromHour * 60;
    const b = k * 1440 + toHour * 60;
    const lo = Math.max(a, m0);
    const hi = Math.min(b, m0 + durMin);
    if (hi > lo) total += hi - lo;
  }
  return Math.round(total * 60000);
}

/**
 * Checks: a feed or news visit that starts more than `gapMs` after the previous one on the same site ended
 * (all devices together). Returns the visits that count as checks.
 */
export function computeChecks<T extends Pick<VisitRow, 'domain' | 'page_type' | 'category' | 'started_at' | 'end_at' | 'engaged_ms'>>(visits: T[], gapMs: number): T[] {
  // A tab that was never looked at (opened in the background, auto-refreshed) is not a check.
  const candidates = visits.filter((v) => v.engaged_ms > 0 && (v.page_type === 'feed' || v.category === 'news')).sort((a, b) => a.started_at - b.started_at);
  const lastEnd = new Map<string, number>();
  const checks: T[] = [];
  for (const v of candidates) {
    const prev = lastEnd.get(v.domain);
    if (prev === undefined || v.started_at - prev > gapMs) checks.push(v);
    lastEnd.set(v.domain, Math.max(prev ?? 0, v.end_at, v.started_at));
  }
  return checks;
}

/** Focus panel: tab switches per focused hour, focused stretches on one visit. */
export function computeFocus(spans: SpanRow[], sessionGapMs: number, stretchGapMs: number, stretchMinMs: number) {
  const focused = spans.filter((s) => s.kind === 'focused');
  const focusedMs = sum(focused.map((s) => s.ended_at - s.started_at));
  let switches = 0;
  const stretches: number[] = [];
  for (const session of computeSessions(focused, sessionGapMs)) {
    const list = session.spans;
    let stretchStart = list[0]!.started_at;
    let stretchEnd = list[0]!.ended_at;
    let stretchMs = list[0]!.ended_at - list[0]!.started_at;
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1]!;
      const b = list[i]!;
      const sameVisit = a.visit_id !== null && a.visit_id === b.visit_id;
      if (!sameVisit) switches++;
      if (sameVisit && b.started_at - stretchEnd <= stretchGapMs) {
        stretchEnd = Math.max(stretchEnd, b.ended_at);
        stretchMs += b.ended_at - b.started_at;
      } else {
        stretches.push(stretchMs);
        stretchStart = b.started_at;
        stretchEnd = b.ended_at;
        stretchMs = b.ended_at - b.started_at;
      }
    }
    void stretchStart;
    stretches.push(stretchMs);
  }
  return {
    focused_ms: focusedMs,
    switches,
    switches_per_hour: focusedMs > 0 ? switches / (focusedMs / 3_600_000) : null,
    stretch_count: stretches.length,
    median_stretch_ms: median(stretches),
    long_stretches: stretches.filter((s) => s >= stretchMinMs).length,
  };
}

// ------------------------------------------------------------------------------------------- week result

export interface TargetProgress {
  id: string;
  label: string;
  op: '<=' | '>=' | null;
  target: number;
  actual: number | null;
  unit: string;
  met: boolean | null;
  days_met?: number;
  days?: number;
  note?: string;
}

/** A target in a week with nothing recorded: no value and neither on nor off target (shown as "not enough data yet"). */
export function unmeasured(t: TargetProgress): TargetProgress {
  return { id: t.id, label: t.label, op: t.op, target: t.target, actual: null, unit: t.unit, met: null };
}

/** A week's targets as they should be shown: stored weeks from before `unmeasured` are corrected here too. */
export function shownTargets(p: Pick<WeekPanels, 'has_data' | 'goals'>): TargetProgress[] {
  return p.has_data ? p.goals.targets : p.goals.targets.map(unmeasured);
}

export interface WeekPanels {
  week_start: string;
  tz: string;
  start: number;
  end: number;
  complete: boolean;
  days: string[];
  days_elapsed: number;
  computed_at: number;
  has_data: boolean;
  headline: {
    engaged_ms: number;
    media_ms: number;
    impressions: number;
    unique_items: number;
    checks_per_day: number;
    read_share: number | null;
    chosen_share: number | null;
    distinct_sources: number;
    overlap_ms: number;
    long_reads_finished: number;
  };
  intake: { total_ms: number; by_category: { category: string; ms: number }[]; by_day: { day: string; ms: number }[];
    /** Time per day and category, split by how it arrived (chosen; served or redirected; the rest unknown). Absent in summaries stored before 2026-12-20. */
    by_day_kind?: { day: string; category: string; ms: number; chosen_ms: number; served_ms: number }[]; coverage: Coverage; media_ms: number; by_device: { device_id: string; ms: number }[] };
  checking: {
    checks: number;
    checks_per_day: number;
    by_day: { day: string; checks: number; first_check_min: number | null }[];
    first_check_median_min: number | null;
    top_sites: { domain: string; checks: number }[];
    sessions: number;
    late_night_sessions: number;
    late_night_ms: number;
    longest_session_ms: number;
  };
  depth: { article_ms: number; read_ms: number; partial_ms: number; skim_ms: number; read_share: number | null; skim_share: number | null; long_reads_finished: number; long_reads_opened: number; coverage: Coverage };
  focus: ReturnType<typeof computeFocus>;
  overlap: ReturnType<typeof computeOverlap>;
  chosen_served: {
    impressions: Record<'chosen' | 'served' | 'blocked' | 'redirect_blocked' | 'unknown', number>;
    unique_items: number;
    engaged_ms: Record<'chosen' | 'served' | 'redirect_blocked' | 'unknown', number>;
    coverage_items: Coverage;
    coverage_time: Coverage;
    blocked_by: { filter: string; kind: string; items: number }[];
  };
  range: {
    distinct_domains: number;
    distinct_accounts: number;
    top_domains: { domain: string; ms: number; share: number; category: string | null; chosen_ms?: number; served_ms?: number }[];
    top3_domain_share: number | null;
    top_accounts: { account: string; impressions: number; share: number }[];
    top3_account_share: number | null;
  };
  quality: { news_visits: number; rated: number; mean: number | null; coverage: Coverage };
  freshness: { article_visits: number; dated: number; within_48h: number; older_than_year: number; within_48h_share: number | null; older_share: number | null; coverage: Coverage };
  goals: {
    targets: TargetProgress[];
    valued_ms: number;
    low_ms: number;
    untagged_ms: number;
    valued_items: number;
    low_items: number;
    topics: { topic: string; intention: 'more' | 'less'; ms: number; items: number; baseline_ms: number | null; neglected: boolean }[];
  };
  topic_totals: Record<string, { ms: number; items: number }>;
  labels: Coverage;
  devices: Record<string, string>;
  baseline: { weeks: number; building: boolean; headline: Partial<WeekPanels['headline']> | null; week_starts: string[] };
}

export interface WeekInput {
  visits: VisitRow[];
  /** Visits shortly before the week, for the first check's "previous visit". */
  priorVisits: VisitRow[];
  spans: SpanRow[];
  items: ItemAgg;
  deviceNames: Record<string, string>;
  /** When the very first visit on record began. Days before it are not averaged over (a first week that began part-way through). */
  first_at?: number | null;
}

function share(part: number, whole: number) {
  return whole > 0 ? part / whole : null;
}

function targetLabel(t: Target): string {
  const most = (op: string) => (op === '<=' ? 'At most' : 'At least');
  switch (t.kind) {
    case 'category_minutes_per_day':
      return `${most(t.op)} ${t.value} min a day on ${t.category}`;
    case 'domain_minutes_per_day':
      return `${most(t.op)} ${t.value} min a day on ${t.domain}`;
    case 'long_reads_per_week':
      return t.op === '<=' ? `At most ${t.value} long read${t.value === 1 ? '' : 's'} a week` : `Finish ${t.value} long read${t.value === 1 ? '' : 's'} a week`;
    case 'chosen_share':
      return `${most(t.op)} ${Math.round(t.value * 100)}% of my time chosen, not served`;
    case 'checks_per_day':
      return `${most(t.op)} ${t.value} checks a day`;
    case 'no_feeds_before':
      return `No feeds before ${String(t.hour).padStart(2, '0')}:00`;
  }
}

const cmp = (op: '<=' | '>=', actual: number, target: number) => (op === '<=' ? actual <= target : actual >= target);

/** Computes every panel for one week from already-loaded rows. Pure: same input → same output. */
export function computePanels(settings: Settings, weekStart: string, input: WeekInput, now: number, baseline: WeekPanels[] = []): WeekPanels {
  const tz = settings.home_tz;
  const th = settings.thresholds;
  const wb = weekBounds(weekStart, tz);
  const complete = now >= wb.end;
  const today = localDay(now, tz);
  const daysElapsed = complete ? 7 : Math.max(1, wb.days.filter((d) => d <= today).length);
  // The days of this week that "a day" averages and "days met" count over: the days so far, less any before recording
  // began. Without this a first week that started on Sunday showed one day's reading spread over seven.
  const firstDay = input.first_at ? localDay(input.first_at, tz) : null;
  const recorded = wb.days.slice(0, daysElapsed).filter((d) => !firstDay || d >= firstDay);
  const elapsedDays = recorded.length ? recorded : wb.days.slice(0, daysElapsed);
  const recordedDays = elapsedDays.length;
  const inWeek = (t: number) => t >= wb.start && t < wb.end;
  const dayIndex = (day: string) => (day < wb.days[0]! ? wb.days[0]! : day > wb.days[6]! ? wb.days[6]! : day);

  // Category fallback: live rule match for domains not yet labeled by the cron.
  const visits = input.visits
    .filter((v) => inWeek(v.started_at))
    .map((v) => (v.category ? v : { ...v, category: ruleFor(settings, v.domain)?.category ?? null }));
  const spans = input.spans
    .map((s) => ({ ...s, started_at: Math.max(s.started_at, wb.start), ended_at: Math.min(s.ended_at, wb.end) }))
    .filter((s) => s.ended_at > s.started_at);

  // Intake
  const engaged = sum(visits.map((v) => v.engaged_ms));
  const byCat = new Map<string, number>();
  let categorized = 0;
  for (const v of visits) {
    const c = v.category ?? 'unknown';
    byCat.set(c, (byCat.get(c) ?? 0) + v.engaged_ms);
    if (v.category) categorized += v.engaged_ms;
  }
  const byDay = new Map<string, number>(wb.days.map((d) => [d, 0]));
  for (const v of visits) byDay.set(dayIndex(v.local_day), (byDay.get(dayIndex(v.local_day)) ?? 0) + v.engaged_ms);
  const byDayKind = new Map<string, { day: string; category: string; ms: number; chosen_ms: number; served_ms: number }>();
  const domainArrival = new Map<string, { chosen: number; served: number }>();
  for (const v of visits) {
    const day = dayIndex(v.local_day);
    const category = v.category ?? 'unknown';
    const k = `${day}|${category}`;
    const r = byDayKind.get(k) ?? { day, category, ms: 0, chosen_ms: 0, served_ms: 0 };
    const a = domainArrival.get(v.domain) ?? { chosen: 0, served: 0 };
    r.ms += v.engaged_ms;
    if (v.arrival === 'chosen') {
      r.chosen_ms += v.engaged_ms;
      a.chosen += v.engaged_ms;
    } else if (v.arrival === 'served' || v.arrival === 'redirect_blocked') {
      r.served_ms += v.engaged_ms;
      a.served += v.engaged_ms;
    }
    byDayKind.set(k, r);
    domainArrival.set(v.domain, a);
  }
  const byDevice = new Map<string, number>();
  for (const v of visits) byDevice.set(v.device_id, (byDevice.get(v.device_id) ?? 0) + v.engaged_ms);
  const mediaMs = sum(spans.filter((s) => s.kind === 'media').map((s) => s.ended_at - s.started_at));

  // Checking
  const allForChecks = [...input.priorVisits.map((v) => (v.category ? v : { ...v, category: ruleFor(settings, v.domain)?.category ?? null })), ...visits];
  const checks = computeChecks(allForChecks, th.check_gap_ms).filter((v) => inWeek(v.started_at));
  const checksByDay = new Map<string, { checks: number; first: number | null }>(wb.days.map((d) => [d, { checks: 0, first: null }]));
  for (const c of checks) {
    const d = checksByDay.get(dayIndex(c.local_day))!;
    d.checks++;
    const m = localMinuteOfDay(c.started_at, c.tz);
    d.first = d.first === null ? m : Math.min(d.first, m);
  }
  const siteChecks = new Map<string, number>();
  for (const c of checks) siteChecks.set(c.domain, (siteChecks.get(c.domain) ?? 0) + 1);
  const sessions = computeSessions(input.spans, th.session_gap_ms).filter((s) => inWeek(s.start));
  let lateSessions = 0;
  let lateMs = 0;
  for (const s of sessions) {
    const ms = msInLocalWindow(s.start, s.end, s.tz, th.late_night_start_hour, th.late_night_end_hour);
    if (ms > 0) {
      lateSessions++;
      lateMs += ms;
    }
  }
  const firstChecks = [...checksByDay.values()].map((d) => d.first).filter((x): x is number => x !== null);

  // Depth
  const articles = visits.filter((v) => v.page_type === 'article');
  const stateMs = (st: string) => sum(articles.filter((v) => v.read_state === st).map((v) => v.engaged_ms));
  const readMs = stateMs('read');
  const partialMs = stateMs('partial');
  const skimMs = stateMs('skim');
  const ratedArticleMs = readMs + partialMs + skimMs;
  const articleMs = sum(articles.map((v) => v.engaged_ms));
  const longReads = articles.filter((v) => v.word_count >= th.long_read_words);
  const longFinished = new Set(longReads.filter((v) => v.read_state === 'read').map((v) => v.url)).size;

  // Focus + overlap
  const focus = computeFocus(spans, th.session_gap_ms, Math.max(60_000, th.idle_ms * 2), th.stretch_min_ms);
  const overlap = computeOverlap(input.spans, wb.start, wb.end);

  // Chosen vs served
  const imp = { chosen: 0, served: 0, blocked: 0, redirect_blocked: 0, unknown: 0 };
  for (const a of input.items.by_arrival) {
    const k = (a.arrival in imp ? a.arrival : 'unknown') as keyof typeof imp;
    imp[k] += a.impressions;
  }
  const impressions = sum(Object.values(imp));
  // Posts Quiet Feed hid were never on screen: counted on their own line, not as seen.
  const seen = impressions - imp.blocked;
  const eng = { chosen: 0, served: 0, redirect_blocked: 0, unknown: 0 };
  for (const v of visits) {
    const k = (v.arrival in eng ? v.arrival : 'unknown') as keyof typeof eng;
    eng[k] += v.engaged_ms;
  }

  // Range
  const domainMs = new Map<string, number>();
  const domainCat = new Map<string, string | null>();
  for (const v of visits) {
    if (v.engaged_ms > 0) domainMs.set(v.domain, (domainMs.get(v.domain) ?? 0) + v.engaged_ms);
    if (!domainCat.get(v.domain)) domainCat.set(v.domain, v.category);
  }
  const topDomains = [...domainMs.entries()].sort((a, b) => b[1] - a[1]);
  const accounts = [...input.items.accounts].sort((a, b) => b.impressions - a.impressions);
  const accImp = sum(accounts.map((a) => a.impressions));

  // Source quality (news visits)
  const news = visits.filter((v) => v.category === 'news');
  const rated = news.filter((v) => v.quality !== null);

  // Freshness
  const dated = articles.filter((v) => v.published_ms !== null);
  const within48 = dated.filter((v) => v.started_at - v.published_ms! <= 48 * 3_600_000).length;
  const older = dated.filter((v) => v.started_at - v.published_ms! > 365 * 86_400_000).length;

  // Topics (URL labels + item labels)
  const topicTotals: Record<string, { ms: number; items: number }> = {};
  const addTopics = (raw: string | null, ms: number, items: number) => {
    if (!raw) return;
    let list: unknown;
    try {
      list = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(list)) return;
    for (const t of list) {
      if (typeof t !== 'string') continue;
      const e = (topicTotals[t] ??= { ms: 0, items: 0 });
      e.ms += ms;
      e.items += items;
    }
  };
  for (const v of visits) addTopics(v.topics, v.engaged_ms, 0);
  for (const t of input.items.topics) addTopics(t.topics, t.dwell_ms, t.impressions);

  // Goals
  const valuedMs = sum(visits.filter((v) => v.valued === 1).map((v) => v.engaged_ms));
  const lowMs = sum(visits.filter((v) => v.valued === 0).map((v) => v.engaged_ms));
  const valuedItems = sum(input.items.accounts.filter((a) => a.valued === 1).map((a) => a.impressions));
  const lowItems = sum(input.items.accounts.filter((a) => a.valued === 0).map((a) => a.impressions));
  const hasData = visits.length > 0 || spans.length > 0 || impressions > 0;
  const measured: TargetProgress[] = settings.goals.targets.map((t) => {
    const label = targetLabel(t);
    switch (t.kind) {
      case 'category_minutes_per_day':
      case 'domain_minutes_per_day': {
        const perDay = new Map<string, number>(elapsedDays.map((d) => [d, 0]));
        for (const v of visits) {
          const match = t.kind === 'category_minutes_per_day' ? v.category === t.category : v.domain === t.domain || v.domain.endsWith(`.${t.domain}`);
          if (match && perDay.has(dayIndex(v.local_day))) perDay.set(dayIndex(v.local_day), perDay.get(dayIndex(v.local_day))! + v.engaged_ms / 60000);
        }
        const vals = [...perDay.values()];
        const avg = vals.length ? sum(vals) / vals.length : 0;
        return {
          id: t.id, label, op: t.op, target: t.value, actual: Math.round(avg * 10) / 10, unit: 'min/day',
          met: cmp(t.op, avg, t.value), days_met: vals.filter((x) => cmp(t.op, x, t.value)).length, days: vals.length,
          ...(t.kind === 'category_minutes_per_day' && byCat.has('unknown') ? { note: 'Some time is not yet classified.' } : {}),
        };
      }
      case 'long_reads_per_week':
        return { id: t.id, label, op: t.op, target: t.value, actual: longFinished, unit: 'this week', met: complete ? cmp(t.op, longFinished, t.value) : t.op === '>=' && longFinished >= t.value ? true : null };
      case 'chosen_share': {
        const known = eng.chosen + eng.served + eng.redirect_blocked;
        const s = known > 0 ? eng.chosen / known : null;
        return { id: t.id, label, op: t.op, target: t.value, actual: s, unit: 'share', met: s === null ? null : cmp(t.op, s, t.value), note: `Arrival known for ${Math.round((share(known, engaged) ?? 0) * 100)}% of time.` };
      }
      case 'checks_per_day': {
        const avg = checks.length / recordedDays;
        return { id: t.id, label, op: t.op, target: t.value, actual: Math.round(avg * 10) / 10, unit: 'checks/day', met: cmp(t.op, avg, t.value) };
      }
      case 'no_feeds_before': {
        const early = new Set<string>();
        for (const v of visits) {
          if (v.page_type !== 'feed') continue;
          if (localMinuteOfDay(v.started_at, v.tz) < t.hour * 60) early.add(dayIndex(v.local_day));
        }
        const daysMet = elapsedDays.filter((d) => !early.has(d)).length;
        return { id: t.id, label, op: null, target: t.hour, actual: early.size, unit: 'days with an early feed', met: early.size === 0, days_met: daysMet, days: elapsedDays.length };
      }
    }
  });
  // Nothing recorded: "0 minutes of news" is not a goal met, it is nothing measured.
  const targets = hasData ? measured : measured.map(unmeasured);
  const baseTopics = baseline.length
    ? (topic: string) => sum(baseline.map((b) => b.topic_totals[topic]?.ms ?? 0)) / baseline.length
    : () => null;
  const topics = [
    ...settings.goals.more_of.map((topic) => ({ topic, intention: 'more' as const })),
    ...settings.goals.less_of.map((topic) => ({ topic, intention: 'less' as const })),
  ].map(({ topic, intention }) => {
    const t = topicTotals[topic] ?? { ms: 0, items: 0 };
    const b = baseTopics(topic);
    const neglected = intention === 'more' && (t.ms === 0 && t.items === 0 ? true : b !== null && b > 0 && t.ms < b * 0.5);
    return { topic, intention, ms: t.ms, items: t.items, baseline_ms: b, neglected };
  });

  const distinctSources = domainMs.size + accounts.length;
  const panels: WeekPanels = {
    week_start: wb.weekStart,
    tz,
    start: wb.start,
    end: wb.end,
    complete,
    days: wb.days,
    days_elapsed: daysElapsed,
    computed_at: now,
    has_data: hasData,
    headline: {
      engaged_ms: engaged,
      media_ms: mediaMs,
      impressions: seen,
      unique_items: input.items.unique_items,
      checks_per_day: checks.length / recordedDays,
      read_share: share(readMs, ratedArticleMs),
      chosen_share: share(eng.chosen, eng.chosen + eng.served + eng.redirect_blocked),
      distinct_sources: distinctSources,
      overlap_ms: overlap.total_ms,
      long_reads_finished: longFinished,
    },
    intake: {
      total_ms: engaged,
      by_category: [...byCat.entries()].map(([category, ms]) => ({ category, ms })).sort((a, b) => b.ms - a.ms),
      by_day: [...byDay.entries()].map(([day, ms]) => ({ day, ms })),
      by_day_kind: [...byDayKind.values()],
      coverage: cov(categorized, engaged),
      media_ms: mediaMs,
      by_device: [...byDevice.entries()].map(([device_id, ms]) => ({ device_id, ms })).sort((a, b) => b.ms - a.ms),
    },
    checking: {
      checks: checks.length,
      checks_per_day: checks.length / recordedDays,
      by_day: [...checksByDay.entries()].map(([day, d]) => ({ day, checks: d.checks, first_check_min: d.first })),
      first_check_median_min: median(firstChecks),
      top_sites: [...siteChecks.entries()].map(([domain, n]) => ({ domain, checks: n })).sort((a, b) => b.checks - a.checks).slice(0, 8),
      sessions: sessions.length,
      late_night_sessions: lateSessions,
      late_night_ms: lateMs,
      longest_session_ms: Math.max(0, ...sessions.map((s) => s.end - s.start)),
    },
    depth: {
      article_ms: articleMs,
      read_ms: readMs,
      partial_ms: partialMs,
      skim_ms: skimMs,
      read_share: share(readMs, ratedArticleMs),
      skim_share: share(skimMs, ratedArticleMs),
      long_reads_finished: longFinished,
      long_reads_opened: new Set(longReads.map((v) => v.url)).size,
      coverage: cov(ratedArticleMs, articleMs),
    },
    focus,
    overlap,
    chosen_served: {
      impressions: imp,
      unique_items: input.items.unique_items,
      engaged_ms: eng,
      coverage_items: cov(impressions - imp.unknown, impressions),
      coverage_time: cov(engaged - eng.unknown, engaged),
      blocked_by: [...(input.items.blocked ?? [])].sort((a, b) => b.items - a.items),
    },
    range: {
      distinct_domains: domainMs.size,
      distinct_accounts: accounts.length,
      top_domains: topDomains.slice(0, 10).map(([domain, ms]) => ({ domain, ms, share: engaged > 0 ? ms / engaged : 0, category: domainCat.get(domain) ?? null, chosen_ms: domainArrival.get(domain)?.chosen ?? 0, served_ms: domainArrival.get(domain)?.served ?? 0 })),
      top3_domain_share: share(sum(topDomains.slice(0, 3).map(([, ms]) => ms)), engaged),
      top_accounts: accounts.slice(0, 10).map((a) => ({ account: a.account, impressions: a.impressions, share: accImp > 0 ? a.impressions / accImp : 0 })),
      top3_account_share: share(sum(accounts.slice(0, 3).map((a) => a.impressions)), accImp),
    },
    quality: { news_visits: news.length, rated: rated.length, mean: rated.length ? sum(rated.map((v) => v.quality!)) / rated.length : null, coverage: cov(rated.length, news.length) },
    freshness: {
      article_visits: articles.length,
      dated: dated.length,
      within_48h: within48,
      older_than_year: older,
      within_48h_share: share(within48, dated.length),
      older_share: share(older, dated.length),
      coverage: cov(dated.length, articles.length),
    },
    goals: { targets, valued_ms: valuedMs, low_ms: lowMs, untagged_ms: engaged - valuedMs - lowMs, valued_items: valuedItems, low_items: lowItems, topics },
    topic_totals: topicTotals,
    labels: cov(input.items.labeled + visits.filter((v) => v.topics !== null).length, input.items.seen + visits.length),
    devices: input.deviceNames,
    baseline: { weeks: 0, building: true, headline: null, week_starts: [] },
  };
  return withBaseline(panels, baseline);
}

/** Baseline = the trailing 4 weeks that have data; weeks 1–4 are "baseline building" (PRD §10.1). */
export function withBaseline(p: WeekPanels, prior: WeekPanels[]): WeekPanels {
  const weeks = prior.filter((w) => w.has_data);
  if (!weeks.length) return { ...p, baseline: { weeks: 0, building: true, headline: null, week_starts: [] } };
  const avg = (f: (h: WeekPanels['headline']) => number | null) => {
    const vals = weeks.map((w) => f(w.headline)).filter((v): v is number => v !== null);
    return vals.length ? sum(vals) / vals.length : null;
  };
  return {
    ...p,
    baseline: {
      weeks: weeks.length,
      building: weeks.length < 4,
      week_starts: weeks.map((w) => w.week_start),
      headline: {
        engaged_ms: avg((h) => h.engaged_ms) ?? 0,
        media_ms: avg((h) => h.media_ms) ?? 0,
        impressions: avg((h) => h.impressions) ?? 0,
        unique_items: avg((h) => h.unique_items) ?? 0,
        checks_per_day: avg((h) => h.checks_per_day) ?? 0,
        read_share: avg((h) => h.read_share),
        chosen_share: avg((h) => h.chosen_share),
        distinct_sources: avg((h) => h.distinct_sources) ?? 0,
        overlap_ms: avg((h) => h.overlap_ms) ?? 0,
        long_reads_finished: avg((h) => h.long_reads_finished) ?? 0,
      },
    },
  };
}

// ------------------------------------------------------------------------------------------- D1 loading

const RANK_SQL = (o: string) => `(CASE ${o} WHEN 'user' THEN 4 WHEN 'rule' THEN 3 WHEN 'list' THEN 2 WHEN 'ai' THEN 1 ELSE 0 END)`;
/** Pick a field from the URL label or the domain label by origin rank; ties go to the more specific URL label. */
const best = (f: string) =>
  `CASE WHEN lu.${f} IS NOT NULL AND ${RANK_SQL(`lu.${f}_origin`)} >= ${RANK_SQL(`ld.${f}_origin`)} THEN lu.${f} ELSE coalesce(ld.${f}, lu.${f}) END`;

export const VISIT_SELECT = `SELECT v.id, v.device_id, v.domain, v.url, v.page_type, v.arrival, v.surface, v.started_at,
  coalesce(v.ended_at, v.last_heartbeat_at) AS end_at, v.engaged_ms, v.read_state, v.word_count, v.published_ms, v.tz, v.local_day,
  ${best('category')} AS category, ${best('quality')} AS quality, ld.valued AS valued, ${best('topics')} AS topics
  FROM visit v
  LEFT JOIN label lu ON lu.target_type = 'url' AND lu.target = v.url
  LEFT JOIN label ld ON ld.target_type = 'domain' AND ld.target = v.domain`;

export async function loadWeekInput(db: D1Database, settings: Settings, weekStart: string): Promise<WeekInput> {
  const wb = weekBounds(weekStart, settings.home_tz);
  const lookback = settings.thresholds.check_gap_ms + 6 * 3_600_000;
  const { results: allVisits } = await db
    .prepare(`${VISIT_SELECT} WHERE v.started_at >= ? AND v.started_at < ? ORDER BY v.started_at`)
    .bind(wb.start - lookback, wb.end)
    .all<VisitRow>();
  const { results: spans } = await db
    .prepare(
      `SELECT device_id, visit_id, started_at, ended_at, kind, tz FROM focus_span
       WHERE ended_at > ? AND started_at >= ? AND started_at < ? ORDER BY started_at`
    )
    // The lower bound on started_at lets the index skip older history; ingest refuses spans longer than 7 days.
    .bind(wb.start - 86_400_000, wb.start - 9 * 86_400_000, wb.end)
    .all<SpanRow>();
  const range = [wb.start, wb.end];
  const { results: byArrival } = await db
    .prepare(
      `SELECT CASE WHEN blocked_by IS NOT NULL THEN 'blocked' ELSE arrival END AS arrival, count(*) AS impressions,
         count(DISTINCT platform || ':' || platform_item_id) AS unique_items
       FROM item WHERE first_seen_at >= ? AND first_seen_at < ? GROUP BY 1`
    )
    .bind(...range)
    .all<{ arrival: string; impressions: number; unique_items: number }>();
  const uniq = await db
    .prepare(`SELECT count(DISTINCT platform || ':' || platform_item_id) AS n FROM item WHERE first_seen_at >= ? AND first_seen_at < ? AND blocked_by IS NULL`)
    .bind(...range)
    .first<{ n: number }>();
  const { results: accounts } = await db
    .prepare(
      `SELECT i.platform || ':' || i.author AS account, count(*) AS impressions, sum(i.dwell_ms) AS dwell_ms, l.valued AS valued
       FROM item i LEFT JOIN label l ON l.target_type = 'account' AND l.target = i.platform || ':' || i.author
       WHERE i.first_seen_at >= ? AND i.first_seen_at < ? AND i.author IS NOT NULL AND i.blocked_by IS NULL
         AND i.platform NOT IN (${NON_SOURCE_PLATFORMS.map((p) => `'${p}'`).join(',')})
       GROUP BY 1 ORDER BY impressions DESC LIMIT 5000`
    )
    .bind(...range)
    .all<{ account: string; impressions: number; dwell_ms: number; valued: number | null }>();
  const { results: topics } = await db
    .prepare(
      `SELECT l.topics AS topics, count(*) AS impressions, sum(i.dwell_ms) AS dwell_ms
       FROM item i JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
       WHERE i.first_seen_at >= ? AND i.first_seen_at < ? AND l.topics IS NOT NULL AND i.blocked_by IS NULL GROUP BY l.topics`
    )
    .bind(...range)
    .all<{ topics: string | null; impressions: number; dwell_ms: number }>();
  const { results: blocked } = await db
    .prepare(
      `SELECT blocked_by AS filter, kind, count(*) AS items FROM item
       WHERE first_seen_at >= ? AND first_seen_at < ? AND blocked_by IS NOT NULL GROUP BY blocked_by, kind ORDER BY items DESC LIMIT 50`
    )
    .bind(...range)
    .all<{ filter: string; kind: string; items: number }>();
  const labeled = await db
    .prepare(
      `SELECT count(*) AS seen, sum(l.state = 'done') AS labeled FROM item i
       LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
       WHERE i.first_seen_at >= ? AND i.first_seen_at < ? AND i.blocked_by IS NULL`
    )
    .bind(...range)
    .first<{ seen: number; labeled: number | null }>();
  return {
    visits: allVisits.filter((v) => v.started_at >= wb.start),
    priorVisits: allVisits.filter((v) => v.started_at < wb.start),
    spans,
    first_at: (await db.prepare('SELECT min(started_at) AS t FROM visit').first<{ t: number | null }>())?.t ?? null,
    items: { by_arrival: byArrival, unique_items: uniq?.n ?? 0, accounts, topics, labeled: labeled?.labeled ?? 0, seen: labeled?.seen ?? 0, blocked },
    deviceNames: await deviceNames(db),
  };
}

export async function deviceNames(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT d.device_id, coalesce(t.name, d.source, 'device') AS name FROM device d LEFT JOIN machine_token t ON t.id = d.token_id`
    )
    .all<{ device_id: string; name: string }>();
  // Two installs paired with one token (or unnamed) get a short id suffix so they stay distinguishable.
  const counts = new Map<string, number>();
  for (const r of results) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  const out: Record<string, string> = {};
  for (const r of results) out[r.device_id] = counts.get(r.name)! > 1 ? `${r.name} ·${r.device_id.slice(-4)}` : r.name;
  return out;
}

/** A stored week is trusted once it was computed at least two days after the week ended (late uploads settle). */
const SETTLE_MS = 2 * 86_400_000;

async function storedWeek(db: D1Database, weekStart: string): Promise<{ panels: WeekPanels; computed_at: number } | null> {
  const row = await db.prepare('SELECT panels, computed_at FROM weekly_summary WHERE week_start = ?').bind(weekStart).first<{ panels: string; computed_at: number }>();
  if (!row) return null;
  try {
    return { panels: JSON.parse(row.panels) as WeekPanels, computed_at: row.computed_at };
  } catch {
    return null;
  }
}

async function storeWeek(db: D1Database, p: WeekPanels) {
  await db
    .prepare(
      `INSERT INTO weekly_summary (week_start, computed_at, complete, panels) VALUES (?, ?, ?, ?)
       ON CONFLICT(week_start) DO UPDATE SET computed_at = excluded.computed_at, complete = excluded.complete, panels = excluded.panels`
    )
    .bind(p.week_start, p.computed_at, p.complete ? 1 : 0, JSON.stringify(p))
    .run();
}

/** Panels without baseline, using the stored copy for settled weeks. */
async function weekNoBaseline(db: D1Database, settings: Settings, weekStart: string, now: number): Promise<WeekPanels> {
  const wb = weekBounds(weekStart, settings.home_tz);
  const stored = await storedWeek(db, wb.weekStart);
  if (stored && stored.computed_at >= wb.end + SETTLE_MS && stored.panels.tz === settings.home_tz) return stored.panels;
  const p = computePanels(settings, wb.weekStart, await loadWeekInput(db, settings, wb.weekStart), now);
  if (p.complete) await storeWeek(db, p);
  return p;
}

/** Full panels for a week (baseline included). Stores complete weeks. */
export async function computeWeek(db: D1Database, settings: Settings, weekStart?: string, now = Date.now()): Promise<WeekPanels> {
  const tz = settings.home_tz;
  const ws = weekBounds(weekStart ?? weekStartOf(now, tz), tz).weekStart;
  const prior: WeekPanels[] = [];
  for (let i = 1; i <= 4; i++) prior.push(await weekNoBaseline(db, settings, addDays(ws, -7 * i), now));
  const input = await loadWeekInput(db, settings, ws);
  const p = computePanels(settings, ws, input, now, prior);
  if (p.complete) {
    const stored = await storedWeek(db, ws);
    if (!stored || stored.computed_at < p.end + SETTLE_MS || stored.panels.tz !== tz) await storeWeek(db, p);
  }
  return p;
}

/** Compact facts for the narrative (no item text; source names only outside AI-off categories). */
export function narrativeFacts(p: WeekPanels, settings: Settings) {
  const pct = (x: number | null) => (x === null ? null : Math.round(x * 100));
  const min = (ms: number) => Math.round(ms / 60000);
  const off = new Set(settings.ai.categories_off);
  return {
    week: `${p.days[0]} to ${p.days[6]}`,
    baseline_weeks: p.baseline.weeks,
    baseline_building: p.baseline.building,
    this_week: {
      engaged_minutes: min(p.headline.engaged_ms),
      background_media_minutes: min(p.headline.media_ms),
      feed_items_seen: p.headline.impressions,
      unique_feed_items: p.headline.unique_items,
      checks_per_day: Math.round(p.headline.checks_per_day * 10) / 10,
      read_share_of_article_time_pct: pct(p.headline.read_share),
      chosen_share_of_reading_pct: pct(p.headline.chosen_share),
      distinct_sources: p.headline.distinct_sources,
      multi_device_overlap_minutes: min(p.headline.overlap_ms),
      long_reads_finished: p.headline.long_reads_finished,
      late_night_sessions: p.checking.late_night_sessions,
      longest_session_minutes: min(p.checking.longest_session_ms),
      median_first_check: p.checking.first_check_median_min,
    },
    baseline_average: p.baseline.headline
      ? {
          engaged_minutes: min(p.baseline.headline.engaged_ms ?? 0),
          feed_items_seen: Math.round(p.baseline.headline.impressions ?? 0),
          checks_per_day: Math.round((p.baseline.headline.checks_per_day ?? 0) * 10) / 10,
          read_share_of_article_time_pct: pct(p.baseline.headline.read_share ?? null),
          chosen_share_of_reading_pct: pct(p.baseline.headline.chosen_share ?? null),
          distinct_sources: Math.round(p.baseline.headline.distinct_sources ?? 0),
          long_reads_finished: Math.round((p.baseline.headline.long_reads_finished ?? 0) * 10) / 10,
        }
      : null,
    time_by_category_minutes: Object.fromEntries(p.intake.by_category.filter((c) => !off.has(c.category)).map((c) => [c.category, min(c.ms)])),
    category_coverage_pct: pct(p.intake.coverage.share),
    top_sites: p.range.top_domains
      .filter((d) => (!d.category || !off.has(d.category)) && !isUserExcluded(settings, d.domain) && textPolicyFor(settings, d.domain) !== 'none')
      .slice(0, 5)
      .map((d) => d.domain),
    goals: shownTargets(p).map((t) => ({ goal: t.label, actual: t.actual, met: t.met })),
    topics_wanted_more: p.goals.topics.filter((t) => t.intention === 'more').map((t) => ({ topic: t.topic, minutes: min(t.ms), items: t.items, neglected: t.neglected })),
    topics_wanted_less: p.goals.topics.filter((t) => t.intention === 'less').map((t) => ({ topic: t.topic, minutes: min(t.ms), items: t.items })),
    valued_minutes: min(p.goals.valued_ms),
    low_value_minutes: min(p.goals.low_ms),
  };
}

