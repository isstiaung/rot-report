// 2026-12-23, after the adversarial pass: saves taken back stay back, the email names a saved post once,
// Hacker News saves are named and linked, and Find matches any script.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { ingestRecords } from '../src/ingest';
import { bookmarkCounts, bookmarks } from '../src/queries';
import { loadSettings } from '../src/settings';
import { runWeeklySummary, weeklyExtras } from '../src/weekly';
import { type TestEnv, apiReq, item, makeEnv, req, visit } from './helpers';

let t: TestEnv;
const WEEK = '2026-12-07';
const T = Date.UTC(2026, 11, 8, 9, 0);
const now = Date.UTC(2026, 11, 14, 9, 0);
const feed = (n: number) => visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', started_at: T + n * 3_600_000 });
const [v1, v2, v3] = [feed(0), feed(1), feed(2)];
const send = (records: unknown[]) => ingestRecords(t.env, records, { tokenId: null, now });
const post = (v: { id: string }, pid: string, over: Record<string, unknown> = {}) => item({ visit_id: v.id, platform_item_id: pid, first_seen_at: T, ...over });
const change = async (id: string, c: Record<string, unknown>, platform = 'x') => (await handleRequest(apiReq('/api/bookmarks', 'POST', { posts: [{ platform, id }], ...c }), t.env)).status;
const ids = async (a: Parameters<typeof bookmarks>[1] = {}) => (await bookmarks(t.env.DB, a)).bookmarks.map((b) => b.platform_item_id);
const shelfRow = (pid: string) => t.env.DB.prepare('SELECT read_at IS NOT NULL AS read, note, collection FROM bookmark WHERE platform_item_id = ?').bind(pid).first();
const page = async (path: string) => (await handleRequest(req(path), t.env)).text();

beforeAll(async () => {
  t = await makeEnv();
  await send([v1, v2, v3]);
});
afterAll(() => t.dispose());

describe('a save taken back on the site', () => {
  it('takes read state, note and collection with it, so saving again starts fresh', async () => {
    await send([post(v1, '601', { action: 'save', saved_at: T + 1 })]);
    expect(await change('601', { read: true, note: 'old note', collection: 'Old' })).toBe(200);
    await send([post(v2, '601', { unsaved_at: T + 10 })]);
    expect(await ids()).not.toContain('601');
    expect(await shelfRow('601')).toBeNull();
    await send([post(v2, '601', { action: 'save', saved_at: T + 20 })]);
    expect((await bookmarks(t.env.DB, {})).bookmarks.find((b) => b.platform_item_id === '601')).toMatchObject({ read: false, note: null, collection: null });
  });

  it('keeps them when a later save still stands', async () => {
    await send([post(v1, '603', { action: 'save', saved_at: T + 50 })]);
    expect(await change('603', { note: 'keep me' })).toBe(200);
    await send([post(v2, '603', { unsaved_at: T + 5 })]);
    expect(await ids()).toContain('603');
    expect(await shelfRow('603')).toMatchObject({ note: 'keep me' });
  });

  it('accepts no note for a post whose save was undone on another visit', async () => {
    await send([post(v1, '602', { action: 'save', saved_at: T + 1 })]);
    await send([post(v2, '602', { unsaved_at: T + 10 })]);
    expect(await change('602', { note: 'ghost' })).toBe(200);
    expect(await shelfRow('602')).toBeNull();
  });
});

describe('find', () => {
  it('matches words whatever their case, in any script, and still pages and counts', async () => {
    await send([
      post(v1, '611', { author: 'ann', text: 'Привет, мир', action: 'save', saved_at: T + 100 }),
      post(v1, '612', { author: 'ann', text: 'À l’École normale', action: 'save', saved_at: T + 101 }),
      post(v1, '613', { author: 'ann', text: 'ΑΘΗΝΑ at night', action: 'save', saved_at: T + 102 }),
      post(v1, '614', { author: 'ann', text: 'école buissonnière', action: 'save', saved_at: T + 103 }),
    ]);
    expect(await change('613', { note: 'Ünïcode note', read: true })).toBe(200);
    expect(await ids({ q: 'привет' })).toEqual(['611']);
    expect(await ids({ q: 'ПРИВЕТ МИР' })).toEqual(['611']);
    expect(await ids({ q: 'αθηνα' })).toEqual(['613']);
    expect(await ids({ q: 'ünïcode' })).toEqual(['613']);
    expect(await ids({ q: 'ÉCOLE' })).toEqual(['614', '612']);
    const p1 = await bookmarks(t.env.DB, { q: 'école', limit: 1 });
    expect(p1.bookmarks.map((b) => b.platform_item_id)).toEqual(['614']);
    expect(await ids({ q: 'école', limit: 1, cursor: p1.next_cursor! })).toEqual(['612']);
    expect(await ids({ q: 'école', oldest: true, limit: 1 })).toEqual(['612']);
    expect(await bookmarkCounts(t.env.DB, { q: 'école' })).toEqual({ unread: 2, read: 0 });
    expect(await bookmarkCounts(t.env.DB, { q: 'ΑΘΗΝΑ' })).toEqual({ unread: 0, read: 1 });
  });

  it('the tabs count what the filters leave', async () => {
    expect(await change('611', { collection: 'Russian' })).toBe(200);
    expect(await bookmarkCounts(t.env.DB, { collection: 'Russian' })).toEqual({ unread: 1, read: 0 });
    const all = await bookmarkCounts(t.env.DB, {});
    expect(all.unread + all.read).toBe((await ids({ limit: 200 })).length);
    const html = await page('/app/bookmarks?show=all&collection=Russian');
    expect(html).toContain('<span data-n="u" data-v="1">1</span>');
    expect(html).toContain('<span data-n="a" data-v="1">1</span>');
    expect(html).toContain('data-coll="Russian"');
    expect(html).toContain('Select all on this page');
    expect(html.indexOf('id="bulk"')).toBeLessThan(html.indexOf('<ul class="bookmarks shelf"'));
  });
});

describe('a refused change', () => {
  it('answers with a sentence a person can read, not a code', async () => {
    for (const [path, body] of [['/api/bookmarks', { posts: [], read: true }], ['/api/worth', { target_type: 'item', target: 'x:never', week: WEEK, worth: true }]] as const) {
      const r = await handleRequest(apiReq(path, 'POST', body), t.env);
      expect(r.status).toBe(400);
      expect(((await r.json()) as { description: string }).description).toMatch(/^That (change|answer) could not be saved.*\.$/);
    }
  });
});

describe('Hacker News saves', () => {
  it('are named and linked as Hacker News, in the email and on the page', async () => {
    const hn = visit({ url: 'https://news.ycombinator.com/', domain: 'news.ycombinator.com', page_type: 'feed', surface: 'hn:front', started_at: T - 86_400_000 });
    await send([hn, item({ visit_id: hn.id, platform: 'hn', platform_item_id: '4242', kind: 'link', author: null, text: 'Show HN: a small thing', first_seen_at: T - 86_400_000, action: 'save', saved_at: T - 86_400_000 })]);
    const first = (await weeklyExtras(t.env.DB, await loadSettings(t.env.DB), WEEK)).unopened[0]!;
    expect(first).toMatchObject({ who: 'Hacker News', text: 'Show HN: a small thing', url: 'https://news.ycombinator.com/item?id=4242' });
    const html = await page('/app/bookmarks?show=all&platform=hn');
    expect(html).toContain('Open on Hacker News');
    expect(html).toContain('href="https://news.ycombinator.com/item?id=4242"');
    expect(html).not.toContain('Instagram</span>');
  });
});

describe('saved, never opened, in the weekly email', () => {
  it('names a post once: the next email moves on', async () => {
    const s = await loadSettings(t.env.DB);
    const at = Date.UTC(2026, 11, 14, 9, 0);
    const before = (await weeklyExtras(t.env.DB, s, WEEK)).unopened.map((u) => u.id);
    expect(before).toHaveLength(3);
    expect((await runWeeklySummary(t.env, s, { now: at, client: null })).status).toBe('sent');
    for (const id of before) expect(t.sent[0]!.text).toMatch(new RegExp(`(status/|item\\?id=)${id}`));
    const after = (await weeklyExtras(t.env.DB, s, WEEK)).unopened.map((u) => u.id);
    expect(after.filter((id) => before.includes(id))).toEqual([]);
    expect((await runWeeklySummary(t.env, s, { now: at, client: null, force: true })).status).toBe('sent');
    for (const id of before) expect(t.sent[1]!.text).not.toMatch(new RegExp(`(status/|item\\?id=)${id}\\b`));
    // Still on the shelf, and the preview of the email names nothing twice either.
    expect(await ids({ limit: 200 })).toEqual(expect.arrayContaining(before));
  });
});

describe('forget', () => {
  it('never brings back a save whose undo was on the forgotten visit', async () => {
    await send([post(v1, '604', { action: 'save', saved_at: T + 1 })]);
    await send([post(v3, '604', { unsaved_at: T + 10 })]);
    expect(await ids({ limit: 200 })).not.toContain('604');
    await forget(t.env.DB, 'visit', v3.id, now);
    expect(await ids({ limit: 200 })).not.toContain('604');
    // The same when the undo's whole day goes.
    const late = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', started_at: T + 2 * 86_400_000 });
    await send([late, post(v1, '605', { action: 'save', saved_at: T + 1 }), item({ visit_id: late.id, platform_item_id: '605', first_seen_at: T + 2 * 86_400_000, unsaved_at: T + 2 * 86_400_000 })]);
    await forget(t.env.DB, 'day', '2026-12-10', now);
    expect(await ids({ limit: 200 })).not.toContain('605');
  });

  it('takes the email’s memory of a post with the post', async () => {
    expect((await t.env.DB.prepare('SELECT count(*) AS n FROM bookmark WHERE mentioned_at IS NOT NULL').first<{ n: number }>())!.n).toBeGreaterThan(0);
    await forget(t.env.DB, 'domain', 'x.com', now);
    await forget(t.env.DB, 'domain', 'news.ycombinator.com', now);
    expect(await t.env.DB.prepare('SELECT count(*) AS n FROM bookmark').first()).toEqual({ n: 0 });
  });
});
