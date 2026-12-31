import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestRecords } from '../src/ingest';
import { type SpanRow, type VisitRow, computeChecks, computeFocus, computeOverlap, computePanels, computeSessions, computeWeek, msInLocalWindow, withBaseline } from '../src/panels';
import { DEFAULT_SETTINGS, type Settings, saveSettings } from '../src/settings';
import { localDay, weekBounds, weekStartOf, zonedTimeToUtc } from '../src/time';
import { type TestEnv, item, makeEnv, span, visit } from './helpers';

const MIN = 60_000;
const H = 60 * MIN;
const at = (iso: string) => Date.parse(iso);
const s = (device: string, from: string, to: string, extra: Partial<SpanRow> = {}): SpanRow => ({ device_id: device, visit_id: null, started_at: at(from), ended_at: at(to), kind: 'focused', tz: 'UTC', ...extra });

describe('time zones and week boundaries (D-10)', () => {
  it('weeks run Monday 00:00 to Monday 00:00 in the home zone, across DST', () => {
    // Europe/London leaves summer time on Sunday 2026-10-25.
    const wb = weekBounds('2026-10-21', 'Europe/London');
    expect(wb.weekStart).toBe('2026-10-19');
    expect(new Date(wb.start).toISOString()).toBe('2026-10-18T23:00:00.000Z');
    expect(new Date(wb.end).toISOString()).toBe('2026-10-26T00:00:00.000Z');
    expect(wb.end - wb.start).toBe(7 * 24 * H + H);
  });

  it('assigns instants to the home-zone week', () => {
    // Sunday 23:30 in New York is already Monday in UTC.
    const t = at('2026-12-21T04:30:00Z');
    expect(weekStartOf(t, 'America/New_York')).toBe('2026-12-14');
    expect(weekStartOf(t, 'UTC')).toBe('2026-12-21');
    expect(localDay(t, 'Asia/Tokyo')).toBe('2026-12-21');
    expect(new Date(zonedTimeToUtc('2026-12-21', 9, 0, 'Asia/Tokyo')).toISOString()).toBe('2026-12-21T00:00:00.000Z');
  });

  it('measures late-night time in the record’s own zone', () => {
    // 22:30–01:30 in Tokyo = 13:30–16:30 UTC; 90 minutes fall after local midnight.
    expect(msInLocalWindow(at('2026-12-14T13:30:00Z'), at('2026-12-14T16:30:00Z'), 'Asia/Tokyo', 0, 5)).toBe(90 * MIN);
    expect(msInLocalWindow(at('2026-12-14T13:30:00Z'), at('2026-12-14T16:30:00Z'), 'UTC', 0, 5)).toBe(0);
  });
});

describe('overlap across all devices (D-4)', () => {
  it('counts clock time with ≥2 devices focused, the peak, and the combinations', () => {
    const spans = [
      s('A', '2026-12-14T10:00:00Z', '2026-12-14T11:00:00Z'),
      s('B', '2026-12-14T10:30:00Z', '2026-12-14T11:30:00Z'),
      s('C', '2026-12-14T10:45:00Z', '2026-12-14T10:50:00Z'),
      s('B', '2026-12-14T12:00:00Z', '2026-12-14T12:10:00Z'),
      s('A', '2026-12-14T12:10:00Z', '2026-12-14T12:20:00Z'), // touches, does not overlap
      s('C', '2026-12-14T10:00:00Z', '2026-12-14T11:00:00Z', { kind: 'media' }), // media never counts
    ];
    const o = computeOverlap(spans, at('2026-12-14T00:00:00Z'), at('2026-12-15T00:00:00Z'));
    expect(o.total_ms).toBe(30 * MIN);
    expect(o.peak_devices).toBe(3);
    expect(o.combos).toEqual([
      { devices: ['A', 'B'], ms: 25 * MIN },
      { devices: ['A', 'B', 'C'], ms: 5 * MIN },
    ]);
  });

  it('clips to the week', () => {
    const o = computeOverlap([s('A', '2026-12-13T23:00:00Z', '2026-12-14T01:00:00Z'), s('B', '2026-12-13T23:00:00Z', '2026-12-14T01:00:00Z')], at('2026-12-14T00:00:00Z'), at('2026-12-21T00:00:00Z'));
    expect(o.total_ms).toBe(H);
  });
});

describe('sessions, checks and focus (PRD §10.1)', () => {
  it('sessions join focused spans on one device with gaps under 5 minutes, never across devices', () => {
    const ss = computeSessions(
      [
        s('A', '2026-12-14T10:00:00Z', '2026-12-14T10:10:00Z'),
        s('A', '2026-12-14T10:14:00Z', '2026-12-14T10:20:00Z'),
        s('A', '2026-12-14T10:26:00Z', '2026-12-14T10:30:00Z'),
        s('B', '2026-12-14T10:11:00Z', '2026-12-14T10:13:00Z'),
      ],
      5 * MIN
    );
    expect(ss.map((x) => [x.device_id, (x.end - x.start) / MIN])).toEqual([
      ['A', 20],
      ['B', 2],
      ['A', 4],
    ]);
  });

  it('a check is a feed or news visit more than 5 minutes after the previous one on that site (any device)', () => {
    const v = (domain: string, start: string, end: string, page_type = 'feed', category: string | null = null, engaged_ms = 30_000) => ({ domain, page_type, category, started_at: at(start), end_at: at(end), engaged_ms });
    const checks = computeChecks(
      [
        v('x.com', '2026-12-14T08:00:00Z', '2026-12-14T08:02:00Z'), // check
        v('x.com', '2026-12-14T08:04:00Z', '2026-12-14T08:06:00Z'), // 2 min after: same check
        v('x.com', '2026-12-14T08:20:00Z', '2026-12-14T08:21:00Z'), // check
        v('nytimes.com', '2026-12-14T08:20:30Z', '2026-12-14T08:25:00Z', 'article', 'news'), // check (news)
        v('blog.example', '2026-12-14T08:30:00Z', '2026-12-14T08:31:00Z', 'article', 'technology'), // not feed/news
        v('x.com', '2026-12-14T08:25:00Z', '2026-12-14T08:26:00Z'), // 4 min after previous end: not a check
        v('news.example', '2026-12-14T08:40:00Z', '2026-12-14T08:50:00Z', 'article', 'news', 0), // background tab never seen: not a check
      ],
      5 * MIN
    );
    expect(checks.map((c) => `${c.domain}@${new Date(c.started_at).toISOString().slice(11, 16)}`)).toEqual(['x.com@08:00', 'x.com@08:20', 'nytimes.com@08:20']);
  });

  it('a late-night window that wraps midnight (23 → 5) counts time on both sides of midnight', () => {
    expect(msInLocalWindow(at('2026-12-14T23:30:00Z'), at('2026-12-15T01:30:00Z'), 'UTC', 23, 5)).toBe(120 * MIN);
    expect(msInLocalWindow(at('2026-12-14T12:00:00Z'), at('2026-12-14T13:00:00Z'), 'UTC', 23, 5)).toBe(0);
    expect(msInLocalWindow(at('2026-12-14T04:00:00Z'), at('2026-12-14T06:00:00Z'), 'UTC', 23, 5)).toBe(60 * MIN);
  });

  it('focus: switches per focused hour and focused stretches on one page', () => {
    const f = computeFocus(
      [
        s('A', '2026-12-14T10:00:00Z', '2026-12-14T10:08:00Z', { visit_id: 'v1' }),
        s('A', '2026-12-14T10:08:30Z', '2026-12-14T10:15:00Z', { visit_id: 'v1' }), // same page, short gap → one 14.5 min stretch
        s('A', '2026-12-14T10:15:00Z', '2026-12-14T10:20:00Z', { visit_id: 'v2' }), // switch
        s('A', '2026-12-14T10:20:00Z', '2026-12-14T10:30:00Z', { visit_id: 'v3' }), // switch
      ],
      5 * MIN,
      60_000,
      10 * MIN
    );
    expect(f.focused_ms).toBe(29.5 * MIN);
    expect(f.switches).toBe(2);
    expect(f.switches_per_hour).toBeCloseTo(2 / (29.5 / 60));
    expect(f.stretch_count).toBe(3);
    expect(f.long_stretches).toBe(2);
    expect(f.median_stretch_ms).toBe(10 * MIN);
  });
});

function vr(over: Partial<VisitRow>): VisitRow {
  return {
    id: Math.random().toString(36).slice(2), device_id: 'A', domain: 'example.com', url: 'https://example.com/', page_type: 'other', arrival: 'unknown', surface: null,
    started_at: at('2026-12-15T10:00:00Z'), end_at: at('2026-12-15T10:10:00Z'), engaged_ms: 10 * MIN, read_state: 'n/a', word_count: 0, published_ms: null,
    tz: 'UTC', local_day: '2026-12-15', category: null, quality: null, valued: null, topics: null, ...over,
  };
}
const noItems = { by_arrival: [], unique_items: 0, accounts: [], topics: [], labeled: 0, seen: 0 };

describe('computePanels on synthetic data', () => {
  const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), home_tz: 'UTC', goals: { more_of: ['science', 'books'], less_of: ['celebrity'], targets: DEFAULT_SETTINGS.goals.targets } };
  const now = at('2026-12-22T12:00:00Z'); // the week of 14 Dec is complete
  const visits: VisitRow[] = [
    vr({ domain: 'nytimes.com', category: 'news', page_type: 'article', word_count: 2000, read_state: 'read', engaged_ms: 20 * MIN, arrival: 'chosen', quality: 0.8, published_ms: at('2026-12-15T06:00:00Z'), url: 'https://nytimes.com/a', topics: '["science"]', valued: 1 }),
    vr({ domain: 'nytimes.com', category: 'news', page_type: 'article', word_count: 600, read_state: 'skim', engaged_ms: 1 * MIN, arrival: 'chosen', published_ms: at('2024-01-01T00:00:00Z'), url: 'https://nytimes.com/b', started_at: at('2026-12-16T07:00:00Z'), local_day: '2026-12-16' }),
    vr({ domain: 'x.com', category: 'social', page_type: 'feed', engaged_ms: 30 * MIN, arrival: 'served', started_at: at('2026-12-16T06:30:00Z'), end_at: at('2026-12-16T07:00:00Z'), local_day: '2026-12-16', valued: 0 }),
    vr({ domain: 'mystery.example', page_type: 'other', engaged_ms: 9 * MIN }),
  ];
  const p = computePanels(settings, '2026-12-14', { visits, priorVisits: [], spans: [], items: { ...noItems, by_arrival: [{ arrival: 'served', impressions: 40, unique_items: 30 }, { arrival: 'blocked', impressions: 5, unique_items: 5 }, { arrival: 'unknown', impressions: 5, unique_items: 5 }], unique_items: 35 }, deviceNames: {} }, now);

  it('intake by category with coverage (unknown stays visible)', () => {
    expect(p.intake.total_ms).toBe(60 * MIN);
    expect(p.intake.by_category).toEqual([
      { category: 'social', ms: 30 * MIN },
      { category: 'news', ms: 21 * MIN },
      { category: 'unknown', ms: 9 * MIN },
    ]);
    expect(p.intake.coverage).toEqual({ known: 51 * MIN, total: 60 * MIN, share: 51 / 60 });
  });

  it('depth, freshness, quality, chosen vs served, range', () => {
    expect(p.depth.read_share).toBeCloseTo(20 / 21);
    expect(p.depth.long_reads_finished).toBe(1);
    expect(p.freshness).toMatchObject({ article_visits: 2, dated: 2, within_48h: 1, older_than_year: 1 });
    expect(p.quality).toMatchObject({ news_visits: 2, rated: 1, mean: 0.8 });
    expect(p.quality.coverage.share).toBe(0.5);
    expect(p.chosen_served.impressions).toEqual({ chosen: 0, served: 40, blocked: 5, redirect_blocked: 0, unknown: 5 });
    expect(p.chosen_served.coverage_items.share).toBe(0.9);
    expect(p.headline.chosen_share).toBeCloseTo(21 / 51);
    expect(p.range.distinct_domains).toBe(3);
    expect(p.range.top3_domain_share).toBe(1);
  });

  it('goals: targets with actual values, valued vs low, neglected topics', () => {
    const news = p.goals.targets.find((g) => g.id === 'news-30')!;
    expect(news.actual).toBe(3); // 21 min over 7 days
    expect(news.met).toBe(true);
    expect(news.days_met).toBe(7);
    const early = p.goals.targets.find((g) => g.id === 'no-feeds-10')!;
    expect(early.actual).toBe(1);
    expect(early.met).toBe(false);
    expect(p.goals.targets.find((g) => g.id === 'long-reads-3')!.actual).toBe(1);
    expect(p.goals.valued_ms).toBe(20 * MIN);
    expect(p.goals.low_ms).toBe(30 * MIN);
    expect(p.goals.topics.find((x) => x.topic === 'science')!.neglected).toBe(false);
    expect(p.goals.topics.find((x) => x.topic === 'books')!.neglected).toBe(true);
  });

  it('checks per day, first check (local), checks counted once per site burst', () => {
    // nytimes Tue 10:00, x.com Wed 06:30, nytimes Wed 07:00 (news counts too).
    expect(p.checking.checks).toBe(3);
    expect(p.checking.by_day.find((d) => d.day === '2026-12-16')).toMatchObject({ checks: 2, first_check_min: 6 * 60 + 30 });
    expect(p.checking.first_check_median_min).toBe((600 + 390) / 2);
    expect(p.checking.checks_per_day).toBeCloseTo(3 / 7);
  });

  it('baseline: trailing weeks with data; "building" until 4', () => {
    const prior = [1, 2].map((k) => ({ ...p, week_start: `w${k}`, headline: { ...p.headline, engaged_ms: k * H } }));
    const b = withBaseline(p, prior);
    expect(b.baseline).toMatchObject({ weeks: 2, building: true });
    expect(b.baseline.headline!.engaged_ms).toBe(1.5 * H);
    const full = withBaseline(p, [1, 2, 3, 4].map((k) => ({ ...p, headline: { ...p.headline, engaged_ms: k * H } })));
    expect(full.baseline.building).toBe(false);
    expect(withBaseline(p, [{ ...p, has_data: false }]).baseline.weeks).toBe(0);
  });
});

describe('computeWeek from D1', () => {
  let t: TestEnv;
  beforeAll(async () => {
    t = await makeEnv();
  });
  afterAll(() => t.dispose());

  it('uses the home zone, stores complete weeks, compares with earlier weeks', async () => {
    await saveSettings(t.env.DB, { home_tz: 'America/New_York' });
    const now = at('2026-12-23T12:00:00Z');
    // Sunday 2026-12-20 23:30 New York (= Monday 04:30 UTC) belongs to the week of 14 Dec.
    const late = visit({ started_at: at('2026-12-21T04:30:00Z'), last_heartbeat_at: at('2026-12-21T04:40:00Z'), engaged_ms: 10 * MIN, tz: 'America/New_York', utc_offset_min: -300 });
    const prev = visit({ started_at: at('2026-12-09T15:00:00Z'), last_heartbeat_at: at('2026-12-09T15:30:00Z'), engaged_ms: 30 * MIN });
    const it1 = item({ first_seen_at: at('2026-12-15T15:00:00Z'), platform_item_id: 'a1', author: 'bob_test' });
    const it2 = item({ first_seen_at: at('2026-12-15T15:00:01Z'), platform_item_id: 'a1', author: 'bob_test', visit_id: 'VOTHER000000000000000000001' });
    const sp = [
      span({ device_id: 'D1', started_at: at('2026-12-15T15:00:00Z'), ended_at: at('2026-12-15T15:20:00Z') }),
      span({ device_id: 'D2', started_at: at('2026-12-15T15:10:00Z'), ended_at: at('2026-12-15T15:30:00Z') }),
    ];
    const r = await ingestRecords(t.env, [late, prev, it1, it2, ...sp], { tokenId: null, now });
    expect(r.rejected).toEqual([]);
    const settings = { ...DEFAULT_SETTINGS, home_tz: 'America/New_York' };
    const p = await computeWeek(t.env.DB, settings, '2026-12-16', now);
    expect(p.week_start).toBe('2026-12-14');
    expect(p.complete).toBe(true);
    expect(p.headline.engaged_ms).toBe(10 * MIN);
    expect(p.headline.impressions).toBe(2);
    expect(p.headline.unique_items).toBe(1);
    expect(p.overlap.total_ms).toBe(10 * MIN);
    expect(p.checking.late_night_sessions).toBe(0);
    expect(p.baseline).toMatchObject({ weeks: 1, building: true });
    expect(p.baseline.headline!.engaged_ms).toBe(30 * MIN);
    const stored = await t.env.DB.prepare('SELECT complete FROM weekly_summary WHERE week_start = ?').bind('2026-12-14').first();
    expect(stored).toEqual({ complete: 1 });
  });

  it('late records (a phone that was offline) update a week that was already stored', async () => {
    const settings = { ...DEFAULT_SETTINGS, home_tz: 'America/New_York' };
    const later = at('2027-01-05T12:00:00Z');
    const before = await computeWeek(t.env.DB, settings, '2026-12-16', later);
    expect(before.headline.engaged_ms).toBe(10 * MIN);
    await computeWeek(t.env.DB, settings, '2026-12-23', later); // stores 14 Dec again as a settled prior week
    // Stored copy is now settled (computed long after the week ended). A device uploads that week's data late.
    const v = visit({ started_at: at('2026-12-16T15:00:00Z'), last_heartbeat_at: at('2026-12-16T15:20:00Z'), engaged_ms: 20 * MIN, device_id: 'PHONE' });
    await ingestRecords(t.env, [v], { tokenId: null, now: later + MIN });
    const after = await computeWeek(t.env.DB, settings, '2026-12-16', later + 2 * MIN);
    expect(after.headline.engaged_ms).toBe(30 * MIN);
    // The following week's baseline uses the stored copy of 14 Dec: it must include the late 20 minutes.
    // Baseline weeks: 7 Dec (30 min) and 14 Dec (10 + 20 min) → average 30 min (20 min if the stored copy were stale).
    const next = await computeWeek(t.env.DB, settings, '2026-12-23', later + 3 * MIN);
    expect(next.baseline.week_starts).toEqual(expect.arrayContaining(['2026-12-14', '2026-12-07']));
    expect(next.baseline.headline!.engaged_ms).toBe(30 * MIN);
  });
});
