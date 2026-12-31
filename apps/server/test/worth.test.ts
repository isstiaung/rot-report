// 2026-12-22: "Was it worth it?".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { ingestRecords } from '../src/ingest';
import { loadSettings } from '../src/settings';
import { whoEarns, worthPicks } from '../src/worth';
import { type TestEnv, apiReq, item, makeEnv, req, visit } from './helpers';

let t: TestEnv;
const WEEK = '2026-12-07';
const at = Date.UTC(2026, 11, 8, 9, 0);
const now = Date.UTC(2026, 11, 15, 12, 0);
const post = async (path: string, body: unknown) => (await handleRequest(apiReq(path, 'POST', body), t.env)).status;
const page = async (path: string) => (await handleRequest(req(path), t.env)).text();
const n = async (sql: string) => (await t.env.DB.prepare(sql).first<{ n: number }>())!.n;

beforeAll(async () => {
  t = await makeEnv();
  const feed = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', started_at: at, engaged_ms: 900_000, open_ms: 900_000 });
  const pages = Array.from({ length: 5 }, (_, i) => visit({ url: `https://news.example/${i}`, domain: 'news.example', title: `Story ${i}`, page_type: 'article', started_at: at + i * 1000, engaged_ms: 300_000 - i * 1000, open_ms: 400_000 }));
  await ingestRecords(t.env, [
    feed, ...pages,
    visit({ url: 'https://blog.example/a', domain: 'blog.example', title: 'A long read', page_type: 'article', started_at: at, engaged_ms: 120_000, open_ms: 200_000 }),
    visit({ url: 'https://blog.example/glance', domain: 'blog.example', title: 'A glance', page_type: 'article', started_at: at, engaged_ms: 5_000, open_ms: 9_000 }),
    item({ visit_id: feed.id, platform_item_id: '501', author: 'ann_test', text: 'first <i>post</i>', dwell_ms: 40_000, first_seen_at: at }),
    item({ visit_id: feed.id, platform_item_id: '502', author: 'ann_test', text: 'second post', dwell_ms: 30_000, first_seen_at: at }),
    item({ visit_id: feed.id, platform_item_id: '503', author: 'shop_test', kind: 'ad', dwell_ms: 90_000, first_seen_at: at }),
  ], { tokenId: null, now });
});
afterAll(() => t.dispose());

describe('worth it', () => {
  it('picks pages and posts you spent time on: no feeds, ads or glances', async () => {
    const p = await worthPicks(t.env.DB, await loadSettings(t.env.DB), WEEK);
    const ids = p.map((x) => x.target);
    expect(ids).toContain('https://blog.example/a');
    expect(ids).toContain('x:501');
    for (const no of ['https://x.com/home', 'x:503', 'https://blog.example/glance']) expect(ids).not.toContain(no);
    expect(p.length).toBeLessThanOrEqual(10);
  });

  it('stores an answer, shows it, changes it and takes it back', async () => {
    const a = { target_type: 'item', target: 'x:501', week: WEEK };
    expect(await post('/api/worth', { ...a, worth: false })).toBe(200);
    expect(await post('/api/worth', { ...a, worth: true })).toBe(200);
    expect(await t.env.DB.prepare(`SELECT source, worth, week_start FROM worth WHERE target = 'x:501'`).first()).toEqual({ source: 'x:ann_test', worth: 1, week_start: WEEK });
    const html = await page(`/app?week=${WEEK}`);
    expect(html).toContain('Was it worth it?');
    expect(html).toContain('<span id="worth-n">1</span>');
    expect(html).not.toContain('<i>post</i>');
    expect(await post('/api/worth', { ...a, worth: null })).toBe(200);
    expect(await n('SELECT count(*) AS n FROM worth')).toBe(0);
  });

  it('a post is named by its account, with its link: nothing of what it said is kept or shown', async () => {
    const html = await page(`/app?week=${WEEK}`);
    expect(html).toContain('<a href="https://x.com/i/status/501" rel="noreferrer noopener" target="_blank">Post by @ann_test</a>');
    expect(html).not.toContain('second post'); // what that post said
    await t.env.DB.prepare(`UPDATE item SET author = NULL WHERE platform_item_id = '502'`).run();
    expect(await page(`/app?week=${WEEK}`)).toContain('>A post on X</a>');
    await t.env.DB.prepare(`UPDATE item SET author = 'ann_test' WHERE platform_item_id = '502'`).run();
  });

  it('refuses answers about things never recorded, and malformed ones', async () => {
    expect(await post('/api/worth', { target_type: 'url', target: 'https://never.example/', week: WEEK, worth: true })).toBe(400);
    expect(await post('/api/worth', { target_type: 'item', target: 'x:501', week: 'soon', worth: true })).toBe(400);
    expect(await post('/api/worth', { target_type: 'item', target: 'x:501', week: WEEK, worth: 'yes' })).toBe(400);
  });

  it('ranks sources answered at least twice, least worth it first', async () => {
    for (const [target_type, target, worth] of [['item', 'x:501', true], ['item', 'x:502', true], ['url', 'https://news.example/0', false], ['url', 'https://news.example/1', true], ['url', 'https://blog.example/a', true]] as const)
      expect(await post('/api/worth', { target_type, target, worth, week: WEEK })).toBe(200);
    const r = await whoEarns(t.env.DB, at - 1000, now);
    expect(r.map((x) => [x.source, x.yes, x.no])).toEqual([['news.example', 1, 1], ['x:ann_test', 2, 0]]);
    expect(r[1]!.ms).toBe(70_000);
    expect(await page('/app/sources')).toContain('Who earns your time');
  });
});

describe('forget covers the answers', () => {
  it('an account takes its answers with it', async () => {
    await forget(t.env.DB, 'account', 'x:ann_test', now);
    expect(await n(`SELECT count(*) AS n FROM worth WHERE target_type = 'item'`)).toBe(0);
    expect(await n('SELECT count(*) AS n FROM worth')).toBe(3);
  });
  it('a site takes its page answers', async () => {
    await forget(t.env.DB, 'domain', 'news.example', now);
    expect(await n('SELECT count(*) AS n FROM worth')).toBe(1);
  });
  it('everything means everything', async () => {
    await forget(t.env.DB, 'all', '*', now);
    expect(await n('SELECT count(*) AS n FROM worth')).toBe(0);
  });
});
