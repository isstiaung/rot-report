import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { type AiClient, setAiClientFactory } from '../src/ai';
import { runHourly } from '../src/cron';
import { type CanaryDay, evaluateCanary, runCanary } from '../src/daily';
import { forget } from '../src/deletion';
import { coveredBy, ingestRecords, validateRecord } from '../src/ingest';
import { mcpTools, resolveWeek } from '../src/mcp-tools';
import { computeWeek } from '../src/panels';
import { ftsQuery, search } from '../src/queries';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/settings';
import { createPairingCode, listMachineTokens } from '../src/tokens';
import { renderWeeklyEmail, runWeeklySummary } from '../src/weekly';
import { type TestEnv, apiReq, item, makeEnv, req, span, visit } from './helpers';

const MIN = 60_000;
const at = (iso: string) => Date.parse(iso);
let t: TestEnv;
const narrativeCalls: unknown[] = [];
const fake: AiClient = {
  async createNarrative(params) {
    narrativeCalls.push(params);
    return {
      id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_details: null,
      content: [{ type: 'text', text: JSON.stringify({ narrative: 'A quieter week than your recent ones.', reflection_question: 'Which visit are you glad you made?' }) }],
      usage: { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
    } as never;
  },
};

beforeEach(async () => {
  t = await makeEnv();
  narrativeCalls.length = 0;
  setAiClientFactory(() => fake);
});
afterEach(() => t.dispose());
afterAll(() => setAiClientFactory(() => null));

async function seedWeek() {
  const r = await ingestRecords(
    t.env,
    [
      visit({ url: 'https://nytimes.com/story', domain: 'nytimes.com', title: 'Story about otters', page_type: 'article', word_count: 1600, engaged_ms: 6 * MIN, max_scroll_pct: 80, started_at: at('2026-12-15T09:00:00Z'), last_heartbeat_at: at('2026-12-15T09:10:00Z'), arrival: 'chosen' }),
      visit({ id: 'VKEEP0000000000000000000001', url: 'https://keep.example/x', domain: 'keep.example', title: 'Keep me', engaged_ms: 3 * MIN, started_at: at('2026-12-16T09:00:00Z'), last_heartbeat_at: at('2026-12-16T09:05:00Z') }),
      item({ visit_id: 'VFEED0000000000000000000001', platform_item_id: 'i1', author: 'mallory_test', text: 'otters are great', first_seen_at: at('2026-12-15T10:00:00Z') }),
      item({ visit_id: 'VFEED0000000000000000000001', platform_item_id: 'i2', author: 'trent', text: 'beavers too', first_seen_at: at('2026-12-15T10:00:05Z') }),
      item({ visit_id: 'VFEED0000000000000000000001', platform_item_id: 'b1', kind: 'reel', blocked_by: 'reels', text: undefined, first_seen_at: at('2026-12-15T10:00:06Z') }),
      item({ visit_id: 'VFEED0000000000000000000001', platform_item_id: 'b2', kind: 'ad', blocked_by: 'xAds', text: undefined, first_seen_at: at('2026-12-15T10:00:07Z') }),
      item({ visit_id: 'VFEED0000000000000000000001', platform_item_id: 'b3', kind: 'ad', blocked_by: 'xAds', text: undefined, first_seen_at: at('2026-12-15T10:00:08Z') }),
      span({ started_at: at('2026-12-15T09:00:00Z'), ended_at: at('2026-12-15T09:06:00Z') }),
    ],
    { tokenId: null, now: at('2026-12-21T08:00:00Z') }
  );
  expect(r.rejected).toEqual([]);
}

describe('weekly email', () => {
  it('renders text + HTML with headline numbers, narrative, one question and a link, and no tracking pixel', async () => {
    await seedWeek();
    const p = await computeWeek(t.env.DB, DEFAULT_SETTINGS, '2026-12-14', at('2026-12-21T09:00:00Z'));
    const mail = renderWeeklyEmail('https://rotreport.example', p, { narrative: 'Calm week.', question: 'What helped?', note: null });
    expect(mail.subject).toBe('Your week, 14 Dec – 20 Dec');
    expect(mail.text).toContain('Engaged time: 9 min');
    expect(mail.text).toContain('Calm week.');
    expect(mail.text).toContain('What helped?');
    expect(mail.text).toContain('https://rotreport.example/app?week=2026-12-14');
    expect(mail.text).toContain('Baseline building');
    expect(mail.html).toContain('href="https://rotreport.example/app?week=2026-12-14"');
    expect(mail.html).not.toMatch(/<img|url\(|<script/i);
    expect(mail.html.match(/https?:\/\/[^"' <]+/g)!.every((u) => u.startsWith('https://rotreport.example/'))).toBe(true);
    const evil = renderWeeklyEmail('https://rotreport.example', p, { narrative: '<script>x</script>', question: null, note: null });
    expect(evil.html).not.toContain('<script>x');
  });

  it('shows Quiet Feed blocked items by filter and kind', async () => {
    await seedWeek();
    const p = await computeWeek(t.env.DB, DEFAULT_SETTINGS, '2026-12-14', at('2026-12-21T09:00:00Z'));
    expect(p.chosen_served.impressions.blocked).toBe(3);
    expect(p.chosen_served.blocked_by).toEqual([
      { filter: 'xAds', kind: 'ad', items: 2 },
      { filter: 'reels', kind: 'reel', items: 1 },
    ]);
    const html = await (await handleRequest(req('/app?week=2026-12-14'), t.env)).text();
    expect(html).toContain('Hidden by Quiet Feed');
    expect(html).toContain('ad (xAds)'); // kind first: labels sharing a long filter prefix stay distinguishable when truncated
  });

  it('Monday job: sends once at the set hour (home time zone)', async () => {
    await seedWeek();
    await saveSettings(t.env.DB, { home_tz: 'Asia/Tokyo', schedule: { email_hour: 8 } });
    // Sunday 22:07 UTC = Monday 07:07 in Tokyo: too early.
    const early = await runHourly(t.env, at('2026-12-20T22:07:00Z'));
    expect(early.weekly).toBeUndefined();
    expect(t.sent).toHaveLength(0);
    // Sunday 23:07 UTC = Monday 08:07 in Tokyo.
    const first = await runHourly(t.env, at('2026-12-20T23:07:00Z'));
    expect((first.weekly as { result: { status: string } }).result.status).toBe('sent');
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.text).toContain('A quieter week than your recent ones.');
    expect(t.sent[0]!.text).toContain('Which visit are you glad you made?');
    expect(t.sent[0]!.text).not.toContain('still being computed');
    expect(narrativeCalls).toHaveLength(1);
    const again = await runHourly(t.env, at('2026-12-21T02:07:00Z'));
    expect(again.weekly).toEqual({ skipped: 'done' });
    expect(t.sent).toHaveLength(1);
    const tuesday = await runHourly(t.env, at('2026-12-22T00:07:00Z'));
    expect(tuesday.weekly).toEqual({ skipped: 'done' });
    expect(t.sent).toHaveLength(1);
  });

  it('the email and the facts for the written note hold totals, never what a post said', async () => {
    await seedWeek();
    const s = await loadSettings(t.env.DB);
    expect((await runWeeklySummary(t.env, s, { now: at('2026-12-21T09:00:00Z') })).status).toBe('sent');
    const sentToModel = JSON.stringify(narrativeCalls);
    for (const body of [t.sent[0]!.text, t.sent[0]!.html, sentToModel]) {
      expect(body).not.toContain('otters are great'); // what the seeded post said
      expect(body).not.toMatch(/Saved, never opened|\/app\/bookmarks/);
    }
    expect(t.sent[0]!.text).toContain('Feed posts seen');
  });

  it('a missed Monday catches up later in the week without waiting for labels', async () => {
    await seedWeek();
    await t.env.DB.batch([t.env.DB.prepare('DELETE FROM job_run'), t.env.DB.prepare('DELETE FROM weekly_summary')]);
    await saveSettings(t.env.DB, { home_tz: 'Asia/Tokyo', schedule: { email_hour: 8 } });
    const before = t.sent.length;
    // Wednesday 09:07 in Tokyo, a batch still running, Monday never ran.
    const wed = await runHourly(t.env, at('2026-12-23T00:07:00Z'));
    expect((wed.weekly as { result: { status: string } }).result.status).toBe('sent');
    expect(t.sent).toHaveLength(before + 1);
  });

  it('runWeeklySummary is idempotent and stores the narrative', async () => {
    await seedWeek();
    const s = await loadSettings(t.env.DB);
    const now = at('2026-12-21T09:00:00Z');
    expect((await runWeeklySummary(t.env, s, { now })).status).toBe('sent');
    expect((await runWeeklySummary(t.env, s, { now })).status).toBe('already_sent');
    const row = await t.env.DB.prepare('SELECT narrative, question, email_sent_at FROM weekly_summary WHERE week_start = ?').bind('2026-12-14').first<Record<string, unknown>>();
    expect(row).toMatchObject({ narrative: 'A quieter week than your recent ones.', question: 'Which visit are you glad you made?' });
    expect(row!.email_sent_at).toBe(now);
  });
});

describe('forget (PRD §11.6)', () => {
  it('a domain: cascades to visits, items, spans, labels, FTS, summaries; writes a tombstone; keeps the rest', async () => {
    await seedWeek();
    const db = t.env.DB;
    const v = await db.prepare(`SELECT id FROM visit WHERE domain = 'nytimes.com'`).first<{ id: string }>();
    await ingestRecords(t.env, [item({ visit_id: v!.id, platform_item_id: 'n1', text: 'inside nytimes' }), span({ visit_id: v!.id })], { tokenId: null, now: at('2026-12-21T08:00:00Z') });
    await db.batch([
      db.prepare(`INSERT INTO label (target_type, target, category, category_origin, updated_at) VALUES ('domain', 'nytimes.com', 'news', 'rule', 0)`),
      db.prepare(`INSERT INTO label (target_type, target, topics, topics_origin, updated_at) VALUES ('url', 'https://nytimes.com/story', '["ai"]', 'ai', 0)`),
      db.prepare(`INSERT INTO label (target_type, target, topics, topics_origin, updated_at) VALUES ('item', 'x:n1', '["ai"]', 'ai', 0)`),
    ]);
    await computeWeek(db, DEFAULT_SETTINGS, '2026-12-14', at('2026-12-30T00:00:00Z'));
    expect(await db.prepare(`SELECT count(*) AS n FROM weekly_summary WHERE week_start = '2026-12-14'`).first()).toEqual({ n: 1 });

    const res = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'https://www.NYTIMES.com/', stop_recording: false }), t.env);
    expect(await res.json()).toMatchObject({ visits: 1, items: 1, spans: 1 });
    const count = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())!.n;
    expect(await count(`SELECT count(*) AS n FROM visit WHERE domain = 'nytimes.com'`)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM item WHERE platform_item_id = 'n1'`)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM label WHERE target IN ('nytimes.com', 'https://nytimes.com/story', 'x:n1')`)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM visit_fts WHERE visit_fts MATCH 'otters'`)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM weekly_summary WHERE week_start = '2026-12-14'`)).toBe(0);
    expect(await count(`SELECT count(*) AS n FROM deletion WHERE target_type = 'domain' AND target = 'nytimes.com'`)).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM visit`)).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM item`)).toBe(5);
    // A new visit to the domain after the forget is recorded again (tombstones cover the past only).
    const fresh = await ingestRecords(t.env, [visit({ url: 'https://nytimes.com/new', domain: 'nytimes.com', started_at: Date.now() + 1000, last_heartbeat_at: Date.now() + 2000 })], { tokenId: null });
    expect(fresh.accepted).toBe(1);
  });

  it('a domain asks every time whether to stop recording it too', async () => {
    await seedWeek();
    const db = t.env.DB;
    const missing = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'nytimes.com' }), t.env);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: 'choice_required' });
    expect((await db.prepare(`SELECT count(*) AS n FROM visit WHERE domain = 'nytimes.com'`).first<{ n: number }>())!.n).toBe(1);

    const res = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'https://www.nytimes.com/', stop_recording: true }), t.env);
    expect(await res.json()).toMatchObject({ visits: 1, excluded: true });
    expect((await loadSettings(db)).exclusions.extra_hosts).toContain('nytimes.com');
    // From now on the server refuses the site too (exclusions are enforced again server-side).
    const fresh = await ingestRecords(t.env, [visit({ url: 'https://nytimes.com/new', domain: 'nytimes.com', started_at: Date.now() + 1000, last_heartbeat_at: Date.now() + 2000 })], { tokenId: null });
    expect(fresh.accepted).toBe(0);
  });

  it('visit-id tombstones always match, whatever the time', () => {
    const v = validateRecord(visit({ id: 'VID0000000000000000000000001', started_at: at('2026-12-15T09:00:00Z'), last_heartbeat_at: at('2026-12-15T09:01:00Z') }), at('2026-12-16T00:00:00Z'));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(coveredBy(v.record, { target_type: 'visit', target: 'VID0000000000000000000000001', at: 0 })).toBe(true);
    expect(coveredBy(v.record, { target_type: 'domain', target: 'example.com', at: 0 })).toBe(false);
    expect(coveredBy(v.record, { target_type: 'domain', target: 'example.com', at: at('2026-12-15T09:00:00Z') })).toBe(true);
  });

  it('an account, a day, and everything', async () => {
    await seedWeek();
    const db = t.env.DB;
    const n = async (sql: string) => (await db.prepare(sql).first<{ n: number }>())!.n;
    await forget(db, 'account', 'x:mallory_test');
    expect(await n(`SELECT count(*) AS n FROM item WHERE author = 'mallory_test'`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM item WHERE author = 'trent'`)).toBe(1);
    await forget(db, 'day', '2026-12-16');
    expect(await n(`SELECT count(*) AS n FROM visit WHERE local_day = '2026-12-16'`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM visit`)).toBe(1);
    const refused = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'all', target: '*' }), t.env);
    expect(refused.status).toBe(400);
    const all = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'all', target: '*', confirm: 'forget everything' }), t.env);
    expect(all.status).toBe(200);
    for (const table of ['visit', 'item', 'focus_span', 'label', 'weekly_summary']) expect(await n(`SELECT count(*) AS n FROM ${table}`), table).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM visit_fts WHERE visit_fts MATCH 'keep'`)).toBe(0);
    const resend = await ingestRecords(t.env, [visit({ started_at: at('2026-12-15T09:00:00Z'), last_heartbeat_at: at('2026-12-15T09:01:00Z') })], { tokenId: null });
    expect(resend.rejected[0]?.reason).toBe('deleted');
  });
});

describe('pairing with a self-reported device name', () => {
  it('stores it next to the dashboard name (the dashboard name wins) and ignores unknown fields', async () => {
    const { code } = await createPairingCode(t.env, 'Phone');
    const r = await handleRequest(req('/pair', { method: 'POST', body: JSON.stringify({ code, device_name: 'Brave on Pixel', extra: 1 }) }), t.env);
    expect(r.status).toBe(201);
    expect(((await r.json()) as { device_name: string }).device_name).toBe('Phone');
    const [tok] = await listMachineTokens(t.env);
    expect(tok).toMatchObject({ name: 'Phone', reported_name: 'Brave on Pixel' });
    expect(await (await handleRequest(req('/app/devices'), t.env)).text()).toContain('Brave on Pixel');
  });
});

describe('health canary (PRD §11.5)', () => {
  const day = (d: string, items: number, feedMin: number, unknown = 0, visits = 10): CanaryDay => ({ platform: 'x', day: d, visits, engaged_feed_ms: feedMin * MIN, items, unknown_surface_visits: unknown, posts: 0, no_author: 0, no_text: 0 });

  it('flags a >50% drop from the 14-day median, needs enough feed time and history', () => {
    const hist = ['01', '02', '03', '04', '05'].map((d) => day(`2026-12-${d}`, 100, 20));
    expect(evaluateCanary(day('2026-12-06', 30, 20), hist, DEFAULT_SETTINGS).map((f) => f.metric)).toEqual(['items_per_feed_minute']);
    expect(evaluateCanary(day('2026-12-06', 60, 20), hist, DEFAULT_SETTINGS)).toEqual([]);
    expect(evaluateCanary(day('2026-12-06', 0, 2), hist, DEFAULT_SETTINGS)).toEqual([]);
    expect(evaluateCanary(day('2026-12-06', 0, 20), hist.slice(0, 2), DEFAULT_SETTINGS)).toEqual([]);
    expect(evaluateCanary(day('2026-12-06', 100, 20, 9), hist, DEFAULT_SETTINGS).map((f) => f.metric)).toEqual(['surface_identified_share']);
  });

  it('a broken adapter (visits but no items) raises a dashboard alert and one email', async () => {
    const db = t.env.DB;
    for (let i = 1; i <= 7; i++) {
      await db.prepare(`INSERT INTO canary_daily (platform, day, visits, engaged_feed_ms, items, unknown_surface_visits, computed_at) VALUES ('x', ?, 5, ?, 200, 0, 0)`).bind(`2026-12-0${i}`, 20 * MIN).run();
    }
    await ingestRecords(t.env, [visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:for_you', engaged_ms: 25 * MIN, started_at: at('2026-12-08T12:00:00Z'), last_heartbeat_at: at('2026-12-08T12:30:00Z') })], { tokenId: null, now: at('2026-12-09T04:00:00Z') });
    const s = await loadSettings(db);
    const f = await runCanary(t.env, s, '2026-12-08', at('2026-12-09T04:00:00Z'));
    expect(f).toEqual([expect.objectContaining({ platform: 'x', metric: 'items_per_feed_minute', value: 0 })]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.subject).toContain('x adapter');
    expect(await db.prepare(`SELECT count(*) AS n FROM canary_alert WHERE emailed_at IS NOT NULL AND resolved_at IS NULL`).first()).toEqual({ n: 1 });
    await runCanary(t.env, s, '2026-12-08', at('2026-12-09T05:00:00Z'));
    expect(t.sent).toHaveLength(1);
    const health = await handleRequest(apiReq('/api/health', 'GET'), t.env);
    expect(((await health.json()) as { canary_alerts: unknown[] }).canary_alerts).toHaveLength(1);
  });
});

describe('MCP tools', () => {
  it('pages through posts with a cursor: each has its link, none has its words', async () => {
    const recs = Array.from({ length: 7 }, (_, i) => item({ platform_item_id: `${9000 + i}`, text: 'z'.repeat(1500), first_seen_at: at('2026-12-15T10:00:00Z') + i }));
    await ingestRecords(t.env, recs, { tokenId: null, now: at('2026-12-16T00:00:00Z') });
    const tools = mcpTools(t.env);
    const p1 = await tools.items_seen({ since: '2026-12-15', until: '2026-12-15', limit: 5 });
    expect(p1.items).toHaveLength(5);
    expect(p1.items[0]).toMatchObject({ platform: 'x', platform_item_id: '9000', author: 'alice_test', url: 'https://x.com/i/status/9000', arrival: 'served', dwell_ms: 1000, blocked: false });
    for (const k of ['text', 'saved_at', 'unsaved_at']) expect(p1.items[0]).not.toHaveProperty(k);
    expect(JSON.stringify(p1)).not.toContain('zzzz');
    const p2 = await tools.items_seen({ since: '2026-12-15', until: '2026-12-15', limit: 5, cursor: p1.next_cursor! });
    expect(p2.items).toHaveLength(2);
    expect(p2.next_cursor).toBeNull();
    await expect(tools.visits({ since: '2026-12-20', until: '2026-12-01' })).rejects.toThrow(/after since/);
  });

  it('search never passes raw FTS syntax through, and finds pages by their words but posts only by account', async () => {
    expect(ftsQuery('otters AND "beavers" OR (x*')).toBe('"otters" "AND" "beavers" "OR" "x"');
    expect(ftsQuery('***')).toBeNull();
    await seedWeek();
    const r = await mcpTools(t.env).search({ query: 'otters)' });
    expect(r.visits).toHaveLength(1);
    // The post said "otters" when it arrived, but its words were not kept, so no words are matched against posts.
    expect(r.items).toHaveLength(0);
    const byName = await mcpTools(t.env).search({ query: 'mallo' });
    expect(byName.visits).toHaveLength(0);
    expect(byName.items.map((i) => i.author)).toEqual(['mallory_test']);
    expect(JSON.stringify(byName)).not.toContain('otters are great');
  });

  it('daily aggregates per day, platform and kind', async () => {
    await seedWeek();
    const r = await mcpTools(t.env).daily_aggregates({ since: '2026-12-15', until: '2026-12-15' });
    const x = r.days.filter((d) => d.platform === 'x');
    expect(x.find((d) => d.kind === 'post')).toMatchObject({ impressions: 2, unique_items: 2, blocked: 0 });
    expect(x.find((d) => d.kind === 'ad')).toMatchObject({ impressions: 2, blocked: 2 });
    expect(r.days.find((d) => d.kind === '_visits')).toMatchObject({ engaged_ms: 6 * MIN });
  });

  it('weeks resolve in the home zone', () => {
    const s = { ...DEFAULT_SETTINGS, home_tz: 'UTC' };
    const now = at('2026-12-17T12:00:00Z');
    expect(resolveWeek(s, undefined, 'last', now)).toBe('2026-12-07');
    expect(resolveWeek(s, 'current', 'last', now)).toBe('2026-12-14');
    expect(resolveWeek(s, '2026-12-20', 'last', now)).toBe('2026-12-14');
    expect(() => resolveWeek(s, 'soon', 'last', now)).toThrow();
  });
});

describe('headline comparisons mid-week', async () => {
  const { headlineRows } = await import('../src/weekly');
  const base = { engaged_ms: 7 * 3_600_000, impressions: 700, checks_per_day: 4, read_share: 0.2, chosen_share: 0.5, long_reads_finished: 7, distinct_sources: 30, overlap_ms: 0, media_ms: 0, unique_items: 600 };
  const week = (complete: boolean, days: number) =>
    ({ complete, days_elapsed: days, baseline: { weeks: 4, building: false, headline: base, week_starts: [] }, headline: { ...base, engaged_ms: 3_600_000 } }) as never;
  it('scales running totals to the same day of the week; leaves rates alone', () => {
    const rows = Object.fromEntries(headlineRows(week(false, 2)).map((r) => [r.label, r.baseline]));
    expect(rows['Engaged time']).toBe('usual by day 2: 2 h');
    expect(rows['Feed posts seen']).toBe('usual by day 2: 200');
    expect(rows['Checks a day']).toBe('baseline 4');
    expect(rows['Sources']).toBe('full-week baseline 30');
  });
  it('a complete week compares whole weeks', () => {
    const rows = Object.fromEntries(headlineRows(week(true, 7)).map((r) => [r.label, r.baseline]));
    expect(rows['Engaged time']).toBe('baseline 7 h');
    expect(rows['Sources']).toBe('baseline 30');
  });
});
