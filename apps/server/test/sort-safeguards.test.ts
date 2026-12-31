// What sorting does when something goes wrong half way, and the switches that must hold for stored pages.
// Each test here fails if the one check it names is taken out.
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sortHealth, sortStored } from '../src/ai';
import { handleRequest } from '../src/app';
import { runHourly } from '../src/cron';
import { type CanaryDay, computeCanaryDay, evaluateCanary } from '../src/daily';
import { forget } from '../src/deletion';
import type { Env } from '../src/env';
import { ingestRecords } from '../src/ingest';
import { renameTopic } from '../src/labels';
import { DEFAULT_SETTINGS, type Settings, loadSettings, saveSettings } from '../src/settings';
import { setClaudeCallFactory, setSortFetch } from '../src/sort';
import { type TestEnv, item, makeEnv, req, visit } from './helpers';
import { clefAnswer, fakeAi, topicId } from './sorter-fakes';

const NOW = Date.UTC(2026, 11, 16, 12, 0);
let t: TestEnv;
let settings: Settings;
const withAi = (AI: Env['AI'], extra: Partial<Env> = {}): Env => ({ ...t.env, AI, ...extra });
const label = (target: string) => t.env.DB.prepare('SELECT * FROM label WHERE target = ?').bind(target).first<Record<string, unknown>>();
const usage = async () => (await t.env.DB.prepare('SELECT model, requests, targets, input_tokens, usd FROM sort_usage ORDER BY model').all<Record<string, number | string>>()).results;

const FEED = visit({ id: 'VXHOME00000000000000000001', url: 'https://x.com/home', domain: 'x.com', title: 'Home / X', page_type: 'feed', surface: 'x:for_you', started_at: NOW - 3600_000, last_heartbeat_at: NOW - 3000_000 });
const telescope = () => item({ id: 'IP1', visit_id: FEED.id, platform_item_id: '1001', author: 'stargazer_test', text: 'A long thread about building a backyard telescope', first_seen_at: NOW - 3000_000 });
const bread = () => item({ id: 'IP2', visit_id: FEED.id, platform_item_id: '1002', author: 'baker_test', text: 'Sourdough crumb shot, 78% hydration', first_seen_at: NOW - 3000_000 });
const news = (over: Record<string, unknown> = {}) =>
  visit({ url: 'https://news.example/a', domain: 'news.example', title: 'Rates rise again', excerpt: 'Central bank moves.', page_type: 'article', started_at: NOW - 2000_000, last_heartbeat_at: NOW - 1900_000, ...over });
/** A service that takes the connection and never answers, until the caller gives up on it. */
const hang: typeof fetch = (_input, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));

beforeEach(async () => {
  if (t) await t.dispose();
  t = await makeEnv();
  settings = await saveSettings(t.env.DB, { home_tz: 'UTC' });
  setSortFetch(null);
  setClaudeCallFactory(() => null);
});
afterAll(() => t.dispose());

describe('when the chosen service is in trouble', () => {
  it('a service that never answers leaves time for the built-in sorter', async () => {
    const s = await saveSettings(t.env.DB, { ai: { sorter: 'custom', sorter_base_url: 'https://ai.example.org/v1', sorter_model: 'model-for-test' } });
    setSortFetch(hang);
    const ai = fakeAi(() => clefAnswer('news'));
    await ingestRecords(withAi(ai.AI), [news()], { tokenId: null, now: NOW });
    const run = await sortStored(withAi(ai.AI), s, { now: NOW, budgetMs: 7_000 });
    expect(run).toMatchObject({ status: 'sorted', sorted: 1 });
    expect(ai.calls).toHaveLength(1);
    expect(await label('https://news.example/a')).toMatchObject({ state: 'done', category: 'news' });
  }, 15_000);

  it('a redirect is not followed, so the words go nowhere the owner did not type', async () => {
    const s = await saveSettings(t.env.DB, { ai: { sorter: 'custom', sorter_base_url: 'https://ai.example.org/v1', sorter_model: 'model-for-test' } });
    const asked: (string | undefined)[] = [];
    setSortFetch(async (_input, init) => {
      asked.push(init?.redirect);
      return new Response(null, { status: 307, headers: { Location: 'https://elsewhere.example/v1/chat/completions' } });
    });
    const ai = fakeAi(() => clefAnswer('science'));
    await ingestRecords(withAi(ai.AI), [FEED, telescope()], { tokenId: null, now: NOW });
    expect(asked).toEqual(['manual']);
    expect(await label('x:1001')).toMatchObject({ state: 'done', category: 'science' }); // the built-in sorter covered
    expect((await sortHealth(withAi(ai.AI), s, NOW + 1000)).sorter.last_problem?.text).toContain('another address');
  });

  it('Claude: a call that is never answered is counted as spent, a refused one is not, and every model that ran is paid for', async () => {
    const s = await saveSettings(t.env.DB, { ai: { sorter: 'claude' } });
    setClaudeCallFactory(() => async () => {
      throw new Anthropic.APIConnectionTimeoutError();
    });
    await ingestRecords(t.env, [FEED, telescope()], { tokenId: null, now: NOW });
    const late = await usage();
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ model: s.ai.label_model, requests: 1, targets: 0 });
    expect(late[0]!.input_tokens).toBeGreaterThan(100);
    expect(late[0]!.usd).toBeGreaterThan(0);

    await t.env.DB.prepare('DELETE FROM sort_usage').run();
    setClaudeCallFactory(() => async () => {
      throw new Anthropic.APIError(401, undefined, 'no', new Headers());
    });
    await ingestRecords(t.env, [telescope()], { tokenId: null, now: NOW });
    expect(await usage()).toEqual([{ model: s.ai.label_model, requests: 1, targets: 0, input_tokens: 0, usd: 0 }]);

    await t.env.DB.prepare('DELETE FROM sort_usage').run();
    const part = { input_tokens: 500, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
    setClaudeCallFactory(() => async () => ({
      id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-4-8', stop_reason: 'end_turn',
      usage: { ...part, iterations: [{ type: 'message', model: s.ai.label_model, ...part }, { type: 'fallback_message', model: 'claude-opus-4-8', ...part }] },
      content: [{ type: 'text', text: JSON.stringify({ items: [{ n: 1, category: 'science', topics: [], tone: 'informative', quality: 'not_applicable' }] }) }],
    }) as never);
    await ingestRecords(t.env, [telescope()], { tokenId: null, now: NOW });
    const both = await usage();
    expect(both.map((u) => u.model).sort()).toEqual(['claude-opus-4-8', s.ai.label_model].sort());
    for (const u of both) expect(u.input_tokens).toBe(500);
    expect(await label('x:1001')).toMatchObject({ state: 'done', category: 'science' });
  });
});

describe('when something else happens while the sorter is thinking', () => {
  it('a post forgotten meanwhile gets no label back', async () => {
    const ai = fakeAi((async () => {
      await forget(t.env.DB, 'account', 'x:stargazer_test', NOW);
      return clefAnswer('science');
    }) as never);
    await ingestRecords(withAi(ai.AI), [FEED, telescope()], { tokenId: null, now: NOW });
    expect(ai.calls).toHaveLength(1);
    expect(await label('x:1001')).toBeNull();
  });

  it('a page forgotten meanwhile gets no label back, and its address is not written again', async () => {
    await ingestRecords(t.env, [news()], { tokenId: null, now: NOW });
    const ai = fakeAi((async () => {
      await forget(t.env.DB, 'domain', 'news.example', NOW);
      return clefAnswer('health');
    }) as never);
    await sortStored(withAi(ai.AI), settings, { now: NOW });
    expect(ai.calls).toHaveLength(1);
    expect(JSON.stringify((await t.env.DB.prepare('SELECT * FROM label').all()).results)).not.toContain('news.example');
  });

  it('answers that cannot be stored are asked for again, and what they cost is still counted', async () => {
    const ai = fakeAi((async () => {
      await t.env.DB.prepare(`CREATE TRIGGER label_write_fails BEFORE INSERT ON label BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`).run();
      return clefAnswer('science');
    }) as never);
    const r = await ingestRecords(withAi(ai.AI), [FEED, telescope()], { tokenId: null, now: NOW });
    expect(r.accepted).toBe(2);
    expect(r.resend).toEqual(['IP1']);
    expect(await usage()).toMatchObject([{ model: 'clef-flash', requests: 1, targets: 1 }]);
  });

  it('a call cut short by the run\'s own time limit is not a failed try', async () => {
    const pages = Array.from({ length: 8 }, (_, i) => news({ url: `https://news.example/${i}`, title: `Story ${i}` }));
    await ingestRecords(t.env, pages, { tokenId: null, now: NOW });
    // Six are answered at once; the last two are still being asked when the time is up.
    let n = 0;
    const ai = fakeAi((() => (++n <= 6 ? clefAnswer('news') : new Promise(() => {}))) as never);
    const run = await sortStored(withAi(ai.AI), settings, { now: NOW, budgetMs: 600 });
    expect(run).toMatchObject({ pages: 8, sorted: 6 });
    const waiting = (await t.env.DB.prepare(`SELECT state, state_reason, ai_attempts FROM label WHERE state <> 'done'`).all()).results;
    expect(waiting).toEqual([{ state: 'pending', state_reason: 'retry', ai_attempts: 0 }, { state: 'pending', state_reason: 'retry', ai_attempts: 0 }]);
    expect((await sortHealth(withAi(ai.AI), settings, NOW + 1000)).sorter).toMatchObject({ ready: true, last_problem: null });
  });

  it('a page that fails with nothing else asked waits two hours, uses up no tries, and the button asks again at once', async () => {
    await ingestRecords(t.env, [news()], { tokenId: null, now: NOW });
    const down = fakeAi(() => new Error('upstream unavailable'));
    for (let i = 0; i < 5; i++) await sortStored(withAi(down.AI), settings, { now: NOW + i * 900_000 });
    expect(down.calls).toHaveLength(1);
    expect(await label('https://news.example/a')).toMatchObject({ state: 'pending', state_reason: 'retry_later', ai_attempts: 0 });
    await sortStored(withAi(down.AI), settings, { now: NOW + 5 * 900_000, all: true });
    expect(down.calls).toHaveLength(2);
    const up = fakeAi(() => clefAnswer('news'));
    await sortStored(withAi(up.AI), settings, { now: NOW + 14 * 900_000 });
    expect(await label('https://news.example/a')).toMatchObject({ state: 'done', category: 'news' });
  });
});

describe('renaming a topic', () => {
  const tag = (topics: string[]) =>
    t.env.DB.prepare(`INSERT OR REPLACE INTO label (target_type, target, category, category_origin, topics, topics_origin, state, updated_at) VALUES ('item', 'x:1', 'science', 'ai', ?, 'ai', 'done', 0)`).bind(JSON.stringify(topics)).run();

  it('changes posts first, so a rename that stops half way can be done again', async () => {
    await tag(['space', 'ai']);
    await t.env.DB.prepare(`CREATE TRIGGER label_update_fails BEFORE UPDATE ON label BEGIN SELECT RAISE(ABORT, 'disk trouble'); END`).run();
    await expect(renameTopic(t.env.DB, 'space', 'astronomy', NOW)).rejects.toThrow();
    expect((await loadSettings(t.env.DB)).topics).toContain('space'); // still offered, so it can be tried again
    await t.env.DB.prepare('DROP TRIGGER label_update_fails').run();
    expect(await renameTopic(t.env.DB, 'space', 'astronomy', NOW)).toEqual({ ok: true, changed: 1, merged: false });
    expect((await label('x:1'))!.topics).toBe('["astronomy","ai"]');
    const topics = (await loadSettings(t.env.DB)).topics;
    expect(topics).toContain('astronomy');
    expect(topics).not.toContain('space');
  });

  it('a name that is gone from the list but still on a post can be renamed again', async () => {
    expect((await renameTopic(t.env.DB, 'space', 'astronomy', NOW)).ok).toBe(true);
    await tag(['space']); // written by a sorter that was asked before the rename
    expect(await renameTopic(t.env.DB, 'space', 'astronomy', NOW)).toEqual({ ok: true, changed: 1, merged: true });
    expect((await label('x:1'))!.topics).toBe('["astronomy"]');
    expect((await loadSettings(t.env.DB)).topics.filter((x) => x === 'astronomy')).toHaveLength(1);
    expect(await renameTopic(t.env.DB, 'never-a-topic', 'x', NOW)).toMatchObject({ ok: false });
  });

  it('a post being sorted while its topic is renamed does not get the old name back', async () => {
    const ai = fakeAi((async () => {
      await renameTopic(t.env.DB, 'space', 'astronomy', NOW);
      return clefAnswer('science', topicId(settings, 'space'));
    }) as never);
    await ingestRecords(withAi(ai.AI), [FEED, telescope()], { tokenId: null, now: NOW });
    expect(await label('x:1001')).toMatchObject({ state: 'done', category: 'science', topics: null }); // sorted, with no topic rather than the old name
  });

  it('a topic renamed by another running copy of the server in the last two seconds is not handed out either', async () => {
    const ai = fakeAi((async () => {
      await loadSettings(t.env.DB); // this copy has just read the list, and would trust that reading for two seconds
      const rest = (await loadSettings(t.env.DB)).topics.filter((x) => x !== 'space');
      await t.env.DB.prepare(`UPDATE settings SET json = json_set(json, '$.topics', json(?)) WHERE id = 1`).bind(JSON.stringify(rest)).run();
      return clefAnswer('science', topicId(settings, 'space'));
    }) as never);
    await ingestRecords(withAi(ai.AI), [FEED, telescope()], { tokenId: null, now: NOW });
    expect(await label('x:1001')).toMatchObject({ state: 'done', category: 'science', topics: null });
  });

  it('a post sorted between the two halves of a rename still ends up with the new name', async () => {
    await tag(['space']);
    // Stands in for a sorter writing the old name just as the list is changed.
    await t.env.DB.prepare(
      `CREATE TRIGGER late_sort AFTER UPDATE ON settings BEGIN
         INSERT OR REPLACE INTO label (target_type, target, category, category_origin, topics, topics_origin, state, updated_at) VALUES ('item', 'x:2', 'science', 'ai', '["space"]', 'ai', 'done', 0);
       END`
    ).run();
    expect((await renameTopic(t.env.DB, 'space', 'astronomy', NOW)).ok).toBe(true);
    await t.env.DB.prepare('DROP TRIGGER late_sort').run();
    expect((await label('x:2'))!.topics).toBe('["astronomy"]');
  });

  it('takes a name as long as the settings page allows', async () => {
    const long = 'a'.repeat(150);
    const s = await loadSettings(t.env.DB);
    await saveSettings(t.env.DB, { ...s, topics: [...s.topics, long] });
    expect((await renameTopic(t.env.DB, long, 'short', NOW)).ok).toBe(true);
    expect((await loadSettings(t.env.DB)).topics).toContain('short');
  });
});

describe('the switches hold for stored pages too', () => {
  const stored = async () => {
    await ingestRecords(t.env, [news()], { tokenId: null, now: NOW });
    expect((await t.env.DB.prepare(`SELECT title, excerpt FROM visit`).first())).toEqual({ title: 'Rates rise again', excerpt: 'Central bank moves.' });
  };

  it('the monthly limit stops the 15-minute job', async () => {
    await stored();
    await t.env.DB.prepare(`INSERT INTO sort_usage (day, model, usd) VALUES ('2026-12-01', 'clef-flash', ?)`).bind(settings.ai.monthly_budget_usd).run();
    const ai = fakeAi(() => clefAnswer('news'));
    expect((await sortStored(withAi(ai.AI), settings, { now: NOW })).status).toBe('budget_reached');
    expect(ai.calls).toHaveLength(0);
  });

  it('a site excluded after its page was recorded is not sent', async () => {
    await stored();
    const s = await saveSettings(t.env.DB, { exclusions: { extra_hosts: ['news.example'] } });
    const ai = fakeAi(() => clefAnswer('news'));
    await sortStored(withAi(ai.AI), s, { now: NOW });
    expect(ai.calls).toHaveLength(0);
    expect(await label('https://news.example/a')).toMatchObject({ state: 'skipped', state_reason: 'excluded' });
  });

  it('a site set to "Nothing" after its page was recorded is not sent', async () => {
    await stored();
    const s = await saveSettings(t.env.DB, { text_policy: { domains: { 'news.example': 'none' } } });
    const ai = fakeAi(() => clefAnswer('news'));
    await sortStored(withAi(ai.AI), s, { now: NOW });
    expect(ai.calls).toHaveLength(0);
    expect(await label('https://news.example/a')).toMatchObject({ state: 'skipped', state_reason: 'text_policy_none' });
  });

  it('a site set to "Title only" after its page was recorded is sorted by its title, without the excerpt', async () => {
    await stored();
    const s = await saveSettings(t.env.DB, { text_policy: { domains: { 'news.example': 'title_only' } } });
    const ai = fakeAi(() => clefAnswer('news'));
    await sortStored(withAi(ai.AI), s, { now: NOW });
    expect(ai.states()).toHaveLength(1);
    expect(ai.states()[0]).toContain('Rates rise again');
    expect(ai.states()[0]).not.toContain('Central bank');
  });

  it('a site set to keep no post text does not look like a page whose layout changed', () => {
    const day = (d: string, no_text: number): CanaryDay => ({ platform: 'x', day: d, visits: 10, engaged_feed_ms: 30 * 60000, items: 300, unknown_surface_visits: 0, posts: 100, no_author: 0, no_text });
    const hist = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((d) => day(d, 2));
    expect(evaluateCanary(day('2026-12-06', 100), hist, DEFAULT_SETTINGS).map((f) => f.metric)).toEqual(['posts_with_text_share']);
    const quiet = { ...DEFAULT_SETTINGS, text_policy: { ...DEFAULT_SETTINGS.text_policy, domains: { 'x.com': 'title_only' as const } } };
    expect(evaluateCanary(day('2026-12-06', 100), hist, quiet)).toEqual([]);
  });
});

describe('image descriptions do not hide a caption reader that stopped working', () => {
  const at = Date.UTC(2026, 11, 8, 9, 0);
  const post = (id: string, over: Record<string, unknown> = {}) => item({ visit_id: FEED.id, platform: 'x', platform_item_id: id, first_seen_at: at, ...over });
  const noText = async () => (await computeCanaryDay(t.env.DB, DEFAULT_SETTINGS, '2026-12-08', at + 3_600_000)).find((d) => d.platform === 'x')!;

  it('a post read only by its image description counts as arriving without its own words', async () => {
    await ingestRecords(t.env, [FEED, post('own', { text: 'A caption' }), post('alt', { text: 'May be an image of a cat', text_stand_in: true }), post('none', { text: undefined })], { tokenId: null, now: at + 1000 });
    const d = await noText();
    expect(d.posts).toBe(3);
    expect(d.no_text).toBe(2);
  });

  it('the caption arriving later, or earlier, settles it: the post has its own words', async () => {
    await ingestRecords(t.env, [FEED, post('later', { text: 'May be an image of a cat', text_stand_in: true }), post('earlier', { text: 'A caption' })], { tokenId: null, now: at + 1000 });
    await ingestRecords(t.env, [post('later', { text: 'A caption' }), post('earlier', { text: 'May be an image of a dog', text_stand_in: true })], { tokenId: null, now: at + 2000 });
    expect((await noText()).no_text).toBe(0);
    // A resend with no words at all changes nothing either way.
    await ingestRecords(t.env, [post('later', { text: undefined }), post('alt2', { text: 'May be an image of a dog', text_stand_in: true })], { tokenId: null, now: at + 3000 });
    await ingestRecords(t.env, [post('alt2', { text: undefined })], { tokenId: null, now: at + 4000 });
    expect((await noText()).no_text).toBe(1);
  });
});

describe('what must be gone when it is said to be gone', () => {
  it('Forget everything also drops the sorter\'s last problem', async () => {
    const down = fakeAi(() => new Error('upstream unavailable'));
    await ingestRecords(withAi(down.AI), [FEED, telescope(), bread()], { tokenId: null, now: NOW });
    expect((await t.env.DB.prepare('SELECT count(*) AS n FROM sort_state').first<{ n: number }>())!.n).toBe(1);
    await forget(t.env.DB, 'all', 'all', NOW);
    expect((await t.env.DB.prepare('SELECT count(*) AS n FROM sort_state').first<{ n: number }>())!.n).toBe(0);
  });

  it('a page title from someone else\'s website is shown as text, never run as markup', async () => {
    const at = Date.UTC(2026, 11, 8, 9, 0);
    const evil = visit({ url: 'https://blog.example/x', domain: 'blog.example', title: 'Hello <img src=x onerror=alert(1)> & goodbye', page_type: 'article', started_at: at, engaged_ms: 300_000, open_ms: 400_000 });
    await ingestRecords(t.env, [evil], { tokenId: null, now: at + 86_400_000 });
    const html = await (await handleRequest(req('/app?week=2026-12-07'), t.env)).text();
    expect(html).toContain('Was it worth it?');
    expect(html).toContain('>Hello &#60;img src=x onerror=alert(1)&#62; &#38; goodbye</a>');
    expect(html).not.toContain('<img src=x');
  });
});
