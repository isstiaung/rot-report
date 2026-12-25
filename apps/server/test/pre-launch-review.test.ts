// Fixes from the review before the public announcement (2026-12-25): per-day figures in a first week that began
// part-way through, a settings page saving over a newer copy, numbers in the CSV export, a skipped local midnight,
// posts seen versus posts hidden, and what Forget leaves behind.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { csvCell } from '../src/export';
import { ingestRecords } from '../src/ingest';
import { computePanels, computeWeek } from '../src/panels';
import { DEFAULT_SETTINGS, loadSettings, saveSettings } from '../src/settings';
import { addDays, dayStart, weekStartOf } from '../src/time';
import { type TestEnv, apiReq, item, makeEnv, visit } from './helpers';

const MIN = 60_000;
const DAY = 86_400_000;

describe('a first week that began part-way through', () => {
  let t: TestEnv;
  beforeAll(async () => {
    t = await makeEnv();
  });
  afterAll(() => t.dispose());

  it('averages "a day" and counts "days met" over the days since recording began', async () => {
    // The last complete week; the very first record is on its Sunday.
    const week = addDays(weekStartOf(Date.now(), 'UTC'), -7);
    const sunday = Date.parse(`${week}T00:00:00Z`) + 6 * DAY;
    const s = await loadSettings(t.env.DB);
    await saveSettings(t.env.DB, { ...s, goals: { ...s.goals, targets: [{ kind: 'domain_minutes_per_day', domain: 'example.com', op: '<=', value: 30 }, { kind: 'no_feeds_before', hour: 10 }] } });
    await ingestRecords(t.env, [visit({ started_at: sunday + 12 * 3_600_000, last_heartbeat_at: sunday + 12 * 3_600_000 + 45 * MIN, open_ms: 45 * MIN, engaged_ms: 45 * MIN })] as never, { tokenId: null });
    const p = await computeWeek(t.env.DB, await loadSettings(t.env.DB), week);
    const site = p.goals.targets.find((g) => g.unit === 'min/day')!;
    // 45 minutes on the one recorded day: over the limit, not "6 minutes a day, met on 6 of 7 days".
    expect(site.actual).toBe(45);
    expect(site.met).toBe(false);
    expect([site.days_met, site.days]).toEqual([0, 1]);
    const early = p.goals.targets.find((g) => g.unit === 'days with an early feed')!;
    expect([early.days_met, early.days]).toEqual([1, 1]);
    expect(p.headline.checks_per_day).toBe(p.checking.checks);
    // The calendar position is unchanged: it was a whole week.
    expect(p.days_elapsed).toBe(7);
  });
});

describe('settings saved from a page that loaded an older copy', () => {
  let t: TestEnv;
  beforeAll(async () => {
    t = await makeEnv();
  });
  afterAll(() => t.dispose());

  it('is refused, so a change made elsewhere is not undone', async () => {
    const loaded = await (await handleRequest(apiReq('/api/settings', 'GET'), t.env)).json<{ version: number; home_tz: string }>();
    // Another tab changes the time zone.
    expect((await handleRequest(apiReq('/api/settings', 'PUT', { ...loaded, home_tz: 'Asia/Kolkata' }), t.env)).status).toBe(200);
    const stale = await handleRequest(apiReq('/api/settings', 'PUT', { ...loaded, topics: ['cricket'] }), t.env);
    expect(stale.status).toBe(409);
    expect(JSON.stringify(await stale.json())).toContain('Reload the page');
    expect((await loadSettings(t.env.DB)).home_tz).toBe('Asia/Kolkata');
    // A script that sends no version still saves.
    expect((await handleRequest(apiReq('/api/settings', 'PUT', { topics: ['cricket'] }), t.env)).status).toBe(200);
  });
});

describe('CSV export', () => {
  it('keeps a negative number a number and still disarms text that looks like a formula', () => {
    expect(csvCell(-300)).toBe('-300');
    expect(csvCell('-300')).toBe(`"'-300"`);
    expect(csvCell('=SUM(A1)')).toBe(`"'=SUM(A1)"`);
  });
});

describe('a day that begins inside a skipped hour', () => {
  it('starts just after the gap, not an hour before midnight', () => {
    // Clocks in these zones go from 00:00 straight to 01:00 on these dates.
    expect(new Date(dayStart('2026-04-24', 'Africa/Cairo')).toISOString()).toBe('2026-04-23T22:00:00.000Z');
    expect(new Date(dayStart('2026-03-29', 'Asia/Beirut')).toISOString()).toBe('2026-03-28T22:00:00.000Z');
    // Zones that change later in the night, or never, are untouched.
    expect(new Date(dayStart('2026-03-08', 'America/New_York')).toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(new Date(dayStart('2026-12-25', 'Asia/Kolkata')).toISOString()).toBe('2026-12-24T18:30:00.000Z');
  });
});

describe('posts seen', () => {
  it('leaves out the posts that were hidden', () => {
    const items = { by_arrival: [{ arrival: 'served', impressions: 1000, unique_items: 900 }, { arrival: 'blocked', impressions: 300, unique_items: 300 }], unique_items: 900, accounts: [], topics: [], labeled: 0, seen: 0 };
    const p = computePanels(structuredClone(DEFAULT_SETTINGS), '2026-12-14', { visits: [], priorVisits: [], spans: [], items, deviceNames: {} }, Date.parse('2026-12-22T00:00:00Z'));
    expect(p.headline.impressions).toBe(1000);
    expect(p.chosen_served.impressions.blocked).toBe(300);
  });
});

describe('forget also removes the record of asking the AI', () => {
  let t: TestEnv;
  beforeAll(async () => {
    t = await makeEnv();
  });
  afterAll(() => t.dispose());

  it('for a site, an account and their posts', async () => {
    const now = Date.now();
    await ingestRecords(t.env, [item({ visit_id: 'ORPHANVISIT000000000000021', platform: 'x', platform_item_id: 'p21', author: 'sample_writer' })] as never, { tokenId: null, now });
    const add = (type: string, target: string, n: number) => t.env.DB.prepare('INSERT INTO ai_request (batch_id, custom_id, target_type, target) VALUES (1, ?, ?, ?)').bind(`c${n}`, type, target).run();
    await add('item', 'x:p21', 1);
    await add('account', 'x:sample_writer', 2);
    await add('domain', 'gone.example', 3);
    await add('domain', 'kept.example', 4);
    await forget(t.env.DB, 'account', 'x:sample_writer');
    await forget(t.env.DB, 'domain', 'gone.example');
    const left = (await t.env.DB.prepare('SELECT target FROM ai_request ORDER BY target').all<{ target: string }>()).results.map((r) => r.target);
    expect(left).toEqual(['kept.example']);
  });
});
