// Post text is never stored: posts are found by what is kept about them (account, site, category, topic, time), and
// what earlier versions saved (a post's words, bookmarks) is never given out by any page, tool, export or email.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { SCRIPT } from '../src/dashboard';
import { forget } from '../src/deletion';
import { ingestRecords } from '../src/ingest';
import { mcpTools } from '../src/mcp-tools';
import { itemsSeen, search } from '../src/queries';
import { findRabbitHoles } from '../src/rabbit';
import { loadSettings, saveSettings } from '../src/settings';
import type { Env } from '../src/env';
import { type TestEnv, apiReq, item, makeEnv, req, visit } from './helpers';

let t: TestEnv;
const at = (iso: string) => Date.parse(iso);
const now = at('2026-12-18T12:00:00Z');
const page = async (path: string) => (await handleRequest(req(path), t.env)).text();
const OLD = 'OLD-WORDS-OF-A-POST';

beforeAll(async () => {
  t = await makeEnv();
  const feed = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', started_at: at('2026-12-15T09:00:00Z'), last_heartbeat_at: at('2026-12-15T09:30:00Z'), engaged_ms: 900_000, open_ms: 900_000 });
  const r = await ingestRecords(
    t.env,
    [
      feed,
      visit({ url: 'https://garden.example/moss', domain: 'garden.example', title: 'Growing moss indoors', excerpt: 'A guide to terrariums', page_type: 'article', started_at: at('2026-12-15T11:00:00Z'), last_heartbeat_at: at('2026-12-15T11:05:00Z') }),
      item({ visit_id: feed.id, platform_item_id: '7001', author: 'quillfern', dwell_ms: 12_400, arrival: 'chosen', first_seen_at: at('2026-12-15T09:01:00Z') }),
      item({ visit_id: feed.id, platform_item_id: '7002', author: 'mossvale', dwell_ms: 3_000, first_seen_at: at('2026-12-15T09:02:00Z') }),
      item({ visit_id: feed.id, platform_item_id: '7003', author: 'QuillFern', kind: 'repost', dwell_ms: 2_000, first_seen_at: at('2026-12-16T09:03:00Z') }),
      item({ visit_id: feed.id, platform_item_id: 'promo-1', author: 'brindleshop', kind: 'ad', dwell_ms: 1_000, first_seen_at: at('2026-12-16T09:04:00Z') }),
      item({ visit_id: feed.id, platform: 'instagram', platform_item_id: 'Cabc12345', author: 'tarnwick', kind: 'reel', dwell_ms: 5_000, first_seen_at: at('2026-12-17T09:05:00Z') }),
    ],
    { tokenId: null, now }
  );
  expect(r.rejected).toEqual([]);
  const label = (target: string, category: string, topics: string[]) =>
    t.env.DB.prepare(`INSERT OR REPLACE INTO label (target_type, target, category, category_origin, topics, topics_origin, state, updated_at) VALUES ('item', ?, ?, 'ai', ?, 'ai', 'done', 0)`).bind(target, category, JSON.stringify(topics));
  await t.env.DB.batch([
    label('x:7001', 'technology', ['ai', 'software']),
    label('x:7002', 'sports', ['sports']),
    label('instagram:Cabc12345', 'technology', ['hardware']),
  ]);
});
afterAll(() => t.dispose());

describe('posts are found by what is kept about them', () => {
  const ids = async (a: Parameters<typeof search>[1]) => (await search(t.env.DB, a)).items.map((i) => i.platform_item_id);

  it('newest first, each with account, site, kind, category, topics, time, seconds on screen, chosen or served, and link', async () => {
    const r = await search(t.env.DB, {});
    expect(r.items.map((i) => i.platform_item_id)).toEqual(['Cabc12345', 'promo-1', '7003', '7002', '7001']);
    expect(r.items[4]).toMatchObject({
      platform: 'x', kind: 'post', author: 'quillfern', category: 'technology', topics: ['ai', 'software'],
      first_seen_at: '2026-12-15T09:01:00.000Z', dwell_ms: 12_400, arrival: 'chosen', blocked: false, url: 'https://x.com/i/status/7001',
    });
    // An ad has no page of its own; the link is always built from the id, never the one an old save stored.
    expect(r.items[1]).toMatchObject({ kind: 'ad', url: null });
    expect(r.items[0]!.url).toBe('https://www.instagram.com/p/Cabc12345/');
    expect(r.visits).toEqual([]);
  });

  it('narrows by site, category, topic, account and time', async () => {
    expect(await ids({ platform: 'instagram' })).toEqual(['Cabc12345']);
    expect(await ids({ category: 'technology' })).toEqual(['Cabc12345', '7001']);
    expect(await ids({ topic: 'Software' })).toEqual(['7001']);
    expect(await ids({ topic: 'soft' })).toEqual([]);
    expect(await ids({ account: '@QUILLFERN' })).toEqual(['7003', '7001']);
    expect(await ids({ account: 'quill' })).toEqual([]);
    expect(await ids({ kind: 'ad' })).toEqual(['promo-1']);
    expect(await ids({ since: at('2026-12-16T00:00:00Z'), until: at('2026-12-17T00:00:00Z') })).toEqual(['promo-1', '7003']);
    expect(await ids({ category: 'technology', platform: 'x', account: 'quillfern' })).toEqual(['7001']);
  });

  it('words match the account name only, never what a post said', async () => {
    expect(await ids({ query: 'quill' })).toEqual(['7003', '7001']);
    expect(await ids({ query: '@Moss' })).toEqual(['7002']);
    expect(await ids({ query: 'OLD-WORDS' })).toEqual([]);
    expect(await ids({ query: '%' })).toEqual([]);
    // The same words still find a page by its title or excerpt.
    const r = await search(t.env.DB, { query: 'moss' });
    expect(r.visits.map((v) => (v as unknown as { title: string }).title)).toEqual(['Growing moss indoors']);
    expect(r.items.map((i) => i.author)).toEqual(['mossvale']);
    expect((await search(t.env.DB, { query: 'terrariums' })).visits).toHaveLength(1);
  });

  it('pages with a cursor, newest first', async () => {
    const p1 = await search(t.env.DB, { limit: 2 });
    expect(p1.items.map((i) => i.platform_item_id)).toEqual(['Cabc12345', 'promo-1']);
    const p2 = await search(t.env.DB, { limit: 2, cursor: p1.next_cursor! });
    expect(p2.items.map((i) => i.platform_item_id)).toEqual(['7003', '7002']);
    const p3 = await search(t.env.DB, { limit: 2, cursor: p2.next_cursor! });
    expect(p3.items.map((i) => i.platform_item_id)).toEqual(['7001']);
    expect(p3.next_cursor).toBeNull();
  });

  it('items_seen takes the same filters, oldest first', async () => {
    const range = { since: at('2026-12-15T00:00:00Z'), until: at('2026-12-18T00:00:00Z') };
    expect((await itemsSeen(t.env.DB, { ...range, account: 'quillfern' })).items.map((i) => i.platform_item_id)).toEqual(['7001', '7003']);
    expect((await itemsSeen(t.env.DB, { ...range, category: 'sports' })).items.map((i) => i.platform_item_id)).toEqual(['7002']);
    expect((await itemsSeen(t.env.DB, { ...range, topic: 'hardware' })).items.map((i) => i.platform_item_id)).toEqual(['Cabc12345']);
    const tools = mcpTools(t.env);
    const viaTool = await tools.items_seen({ since: '2026-12-15', until: '2026-12-17', category: 'technology', account: '@quillfern' });
    expect(viaTool.items).toHaveLength(1);
    expect(viaTool.items[0]).toMatchObject({ category: 'technology', topics: ['ai', 'software'], tone: null, url: 'https://x.com/i/status/7001' });
    const found = await tools.search({ topic: 'ai', since: '2026-12-15', until: '2026-12-15' });
    expect(found.items.map((i) => i.platform_item_id)).toEqual(['7001']);
    await expect(tools.search({ until: 'someday' })).rejects.toThrow(/until/);
  });

  it('the JSON API answers the same way', async () => {
    const r = await handleRequest(apiReq('/api/search?category=technology&platform=x&limit=5', 'GET'), t.env);
    const body = (await r.json()) as { items: { platform_item_id: string }[]; visits: unknown[]; next_cursor: string | null };
    expect(body.items.map((i) => i.platform_item_id)).toEqual(['7001']);
    expect(JSON.stringify(body)).not.toContain(OLD);
  });
});

describe('the Find page', () => {
  it('is called Find, in the menu and on the page, at the address Search had', async () => {
    const html = await page('/app/search');
    expect(html).toContain('<h1>Find</h1>');
    expect(html).toContain('<a href="/app/search" aria-current="page">Find</a>');
    expect(html).not.toMatch(/>Search</);
    expect(html).not.toMatch(/Bookmarks|\/app\/bookmarks/);
    expect(html).toContain('post text is never stored, so posts are found by account, site, category, topic and date');
  });

  it('lets you pick a site, a category and a topic from lists, and a range of days', async () => {
    const html = await page('/app/search?category=technology&topic=ai&site=x&from=2026-12-15&to=2026-12-15');
    for (const control of ['<select id="f-site" name="site">', '<select id="f-cat" name="category">', '<select id="f-topic" name="topic">', '<input id="f-from" type="date" name="from" value="2026-12-15">', '<input id="f-to" type="date" name="to" value="2026-12-15">'])
      expect(html).toContain(control);
    for (const label of ['<label for="f-site">Site</label>', '<label for="f-cat">Category</label>', '<label for="f-topic">Topic</label>', '<label for="f-from">From</label>', '<label for="f-to">To</label>', '<label for="q" class="vh">'])
      expect(html).toContain(label);
    expect(html).toContain('<option value="technology" selected>Technology</option>');
    expect(html).toContain('<option value="ai" selected>ai</option>');
    expect(html).toContain('<option value="national politics">national politics</option>');
    expect(html).toContain('<option value="x" selected>X</option>');
    expect(html).toContain('1 post');
    expect(html).toContain('<b>@quillfern</b><span>X</span><span>Post</span>');
    expect(html).toContain('Technology</span><span>ai, software</span>');
    expect(html).toContain('<span>12 s on screen</span><span>You chose it</span>');
    expect(html).toContain('<a href="https://x.com/i/status/7001" rel="noreferrer noopener" target="_blank">Open on X</a>');
    expect(html).not.toContain('@mossvale');
  });

  it('lists every post when nothing narrows it, and never shows what a post said', async () => {
    const html = await page('/app/search');
    for (const who of ['@quillfern', '@mossvale', '@QuillFern', '@brindleshop', '@tarnwick']) expect(html).toContain(who);
    expect(html).toContain('<span>Ad</span>');
    expect(html).toContain('No link: ads have no page of their own.');
    expect(html).toContain('<span>Not sorted yet</span>');
    expect(html).toContain('<span>3 s on screen</span><span>A feed served it</span>');
    expect(html).toContain('Type a word above to find pages by their title or excerpt.');
    for (const gone of [OLD, 'OLD-LINK', 'OLD-NOTE', 'OLD-COLLECTION']) expect(html).not.toContain(gone);
  });

  it('typed words find pages by title, and posts by account name', async () => {
    const html = await page('/app/search?q=moss');
    expect(html).toContain('>Growing moss indoors</a>');
    expect(html).toContain('@mossvale');
    expect(html).not.toContain('@quillfern');
    const none = await page('/app/search?q=OLD-WORDS-OF-A-POST');
    expect(none).toContain('No posts match.');
    expect(none).toContain('No page titles or excerpts match.');
    expect((none.match(/OLD-WORDS-OF-A-POST/g) ?? []).length).toBe(1); // only the box that holds what was typed
  });

  it('pages older posts with a link, not a script', async () => {
    const many = Array.from({ length: 52 }, (_, i) => item({ visit_id: 'VFINDMANY00000000000000001', platform_item_id: `${8000 + i}`, author: 'fenlowe', first_seen_at: at('2026-12-10T09:00:00Z') + i * 1000 }));
    await ingestRecords(t.env, many, { tokenId: null, now });
    const html = await page('/app/search?q=fenlowe');
    expect(html).toContain('50 on this page');
    const next = /href="(\/app\/search\?q=fenlowe&#38;after=[^"]+)">Older<\/a>/.exec(html);
    expect(next).not.toBeNull();
    const older = await page(next![1]!.replace(/&#38;/g, '&'));
    expect(older).toContain('2 on this page');
    expect(older).toContain('Back to the newest');
    await forget(t.env.DB, 'account', 'x:fenlowe', now);
  });
});

describe('bookmarks are gone, and nothing gives out what was saved before', () => {
  it('has no bookmarks page, route or export', async () => {
    expect((await handleRequest(req('/app/bookmarks'), t.env)).status).toBe(404);
    expect((await handleRequest(apiReq('/api/bookmarks', 'POST', { posts: [{ platform: 'x', id: '7001' }], read: true }), t.env)).status).toBe(404);
    expect((await handleRequest(apiReq('/api/export?format=csv&table=bookmarks', 'GET'), t.env)).status).toBe(400);
    expect(Object.keys(mcpTools(t.env))).toEqual(['items_seen', 'visits', 'search', 'weekly_summary', 'goal_progress', 'daily_aggregates']);
    for (const path of ['/app', '/app/sources', '/app/goals', '/app/data', '/app/health', '/app/settings']) expect(await page(path), path).not.toMatch(/>Bookmarks<|\/app\/bookmarks|data-bm=/);
    expect(SCRIPT).not.toMatch(/\/api\/bookmarks|data-bm|bulk/);
  });

  it('the export has every post without its words, its save or its saved link', async () => {
    const json = await (await handleRequest(apiReq('/api/export?format=json', 'GET'), t.env)).text();
    const data = JSON.parse(json) as { items: Record<string, unknown>[]; bookmarks?: unknown };
    expect(data.items).toHaveLength(5);
    expect(data.bookmarks).toBeUndefined();
    for (const k of ['text', 'saved_at', 'unsaved_at', 'url']) expect(data.items[0]).not.toHaveProperty(k);
    expect(data.items[0]).toMatchObject({ platform: 'x', platform_item_id: '7001', author: 'quillfern', dwell_ms: 12_400, arrival: 'chosen' });
    const csv = await (await handleRequest(apiReq('/api/export?format=csv&table=items', 'GET'), t.env)).text();
    expect(csv.split('\r\n')[0]!.split(',')).not.toEqual(expect.arrayContaining(['text']));
    expect(csv.split('\r\n')[0]).toContain('platform_item_id');
    for (const out of [json, csv]) for (const gone of [OLD, 'OLD-LINK', 'OLD-NOTE', 'OLD-COLLECTION']) expect(out).not.toContain(gone);
  });

  it('no page of the dashboard shows it', async () => {
    for (const path of ['/app?week=2026-12-14', '/app/sources?week=2026-12-14', '/app/goals', '/app/data', '/app/health', '/app/settings', '/app/email', '/app/share?week=2026-12-14'])
      for (const gone of [OLD, 'OLD-LINK', 'OLD-NOTE', 'OLD-COLLECTION']) expect(await page(path), `${path} ${gone}`).not.toContain(gone);
  });
});

describe('rabbit holes on sites that keep no title', () => {
  it('name the site alone: no title for X or Instagram, even one an earlier version saved', () => {
    const span = (visit_id: string, started_at: number, minutes: number) => ({ device_id: 'D', visit_id, started_at, ended_at: started_at + minutes * 60_000, kind: 'focused', tz: 'UTC' });
    const pages = new Map([
      ['a', { domain: 'x.com', title: 'quillfern on X: "OLD-WORDS-OF-A-POST"' }],
      ['b', { domain: 'garden.example', title: 'Growing moss indoors' }],
      ['c', { domain: 'www.instagram.com', title: null }],
    ]);
    const sitting = (order: string[]) => ({ device_id: 'D', start: 0, end: 60 * 60_000, spans: order.map((id, i) => span(id, i * 20 * 60_000, 20)) });
    const [fromX] = findRabbitHoles([sitting(['a', 'b'])] as never, pages);
    expect(fromX!.first).toMatchObject({ domain: 'x.com', title: '' });
    const [fromIg] = findRabbitHoles([sitting(['c', 'b'])] as never, pages);
    expect(fromIg!.first).toMatchObject({ domain: 'instagram.com', title: '' });
    const [fromSite] = findRabbitHoles([sitting(['b', 'a'])] as never, pages);
    expect(fromSite!.first).toMatchObject({ domain: 'garden.example', title: 'Growing moss indoors' });
  });
});

describe('Settings: sorting, your country, and the two record switches', () => {
  it('explains sorting and offers the five sorters, Cloudflare first and chosen', async () => {
    const html = await page('/app/settings');
    expect(html).toContain('<h2>Sorting</h2>');
    expect(html).toContain('Posts are sorted into a category and topic when they arrive, pages within 15 minutes. The words of a post are read once for this and not saved.');
    expect(html).not.toContain('first line of a post');
    // This test server has no Cloudflare sorter (as with "cloudflare_sorter": "off"): the page says so, in the list and under it.
    expect(html).toContain('<p class="note" data-sorter-show="clef">Cloudflare’s sorter is left out of this server, so with this choice nothing is sorted.');
    const withAi = await (await handleRequest(req('/app/settings'), { ...t.env, AI: {} as Env['AI'] })).text();
    expect(withAi).toContain('> Cloudflare (built in, no key)</label>');
    expect(withAi).not.toContain('left out of this server');
    for (const name of ['Cloudflare (left out of this server)', 'Claude (your key)', 'OpenAI (your key)', 'Gemini (your key)', 'Another OpenAI-compatible service']) expect(html).toContain(`> ${name}</label>`);
    expect(html).toContain('<input type="radio" name="sorter" value="clef" data-path="ai.sorter" data-type="str" checked>');
    // What the own-key choices need is on the page but hidden while Cloudflare is the choice.
    expect(html).toContain('<p class="note" data-sorter-show="claude openai gemini custom" hidden>With this choice the words of each post are sent to that company to be sorted.</p>');
    for (const secret of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CUSTOM_AI_KEY']) expect(html).toContain(`<code>npx wrangler secret put ${secret}</code> in apps/server`);
    expect(html).toContain('<div class="field" data-sorter-show="openai gemini custom" hidden><label for="f-sorter-model">Model name');
    expect(html).toContain('<div class="field" data-sorter-show="custom" hidden><label for="f-sorter-url">Address of the service');
    // Never a field for a key.
    expect(html).not.toMatch(/<input[^>]*(type="password"|name="[^"]*key|data-path="[^"]*key)/i);
    expect(html).toContain('<label for="f-country">Your country</label>');
    expect(html).toContain('Used so “national politics” means your country’s.');
    expect(html).toContain('data-path="ai.clef_model"');
    expect(html).toContain('id="f-ai-min_confidence" type="number" inputmode="decimal" step="any" data-path="ai.min_confidence" data-type="num" data-scale="0.01" value="40"');
  });

  it('shows what the chosen sorter needs, and says whether its key is set', async () => {
    const s = await loadSettings(t.env.DB);
    await saveSettings(t.env.DB, { ...s, home_country: 'Freedonia', ai: { ...s.ai, sorter: 'custom', sorter_model: 'model-x', sorter_base_url: 'https://ai.example/v1' } });
    const html = await page('/app/settings');
    expect(html).toContain('<input type="radio" name="sorter" value="custom" data-path="ai.sorter" data-type="str" checked>');
    expect(html).toContain('<p class="note" data-sorter-show="claude openai gemini custom">With this choice');
    expect(html).toContain('<p class="note" data-sorter-show="custom">Its key is a Worker secret called <code>CUSTOM_AI_KEY</code>, which is not set yet. To set it, run <code>npx wrangler secret put CUSTOM_AI_KEY</code> in apps/server.');
    expect(html).toContain('<p class="note" data-sorter-show="openai" hidden>');
    expect(html).toContain('data-path="ai.sorter_model" data-type="str" value="model-x"');
    expect(html).toContain('data-path="ai.sorter_base_url" data-type="str" value="https://ai.example/v1"');
    expect(html).toContain('data-path="home_country" data-type="str" value="Freedonia"');
    const withKey = await (await handleRequest(req('/app/settings'), { ...t.env, CUSTOM_AI_KEY: 'k' })).text();
    expect(withKey).toContain('<code>CUSTOM_AI_KEY</code>, which is set. To change it, run');
    expect(withKey).not.toContain('>k<');
    await saveSettings(t.env.DB, { ...(await loadSettings(t.env.DB)), ai: { ...s.ai } });
  });

  it('Record X and Record Instagram mirror the never-record list', async () => {
    const on = await page('/app/settings');
    expect(on).toContain('<input type="checkbox" role="switch" data-rec="x.com twitter.com" checked> Record X</label>');
    expect(on).toContain('<input type="checkbox" role="switch" data-rec="instagram.com" checked> Record Instagram</label>');
    expect(on).toContain('Off means nothing on that site is recorded, not even time.');
    const s = await loadSettings(t.env.DB);
    await saveSettings(t.env.DB, { ...s, exclusions: { ...s.exclusions, extra_hosts: ['x.com', 'twitter.com'] } });
    const off = await page('/app/settings');
    expect(off).toContain('<input type="checkbox" role="switch" data-rec="x.com twitter.com"> Record X</label>');
    expect(off).toContain('data-rec="instagram.com" checked> Record Instagram');
    await saveSettings(t.env.DB, { ...(await loadSettings(t.env.DB)), exclusions: s.exclusions });
  });

  it('every field on the page has a name a screen reader can say', async () => {
    const html = await page('/app/settings');
    const body = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
    const labelled = new Set([...body.matchAll(/<label for="([^"]+)"/g)].map((m) => m[1]));
    for (const m of body.matchAll(/<(input|select|textarea)\b([^>]*)>/g)) {
      const attrs = m[2]!;
      if (/type="hidden"/.test(attrs)) continue;
      const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
      const named = /aria-label="/.test(attrs) || (id !== undefined && labelled.has(id));
      // A checkbox or radio written inside its own <label> is named by it.
      const wrapped = /type="(checkbox|radio)"/.test(attrs) && new RegExp(`<label[^>]*>(?:(?!</label>).)*${m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 's').test(body);
      expect(named || wrapped, m[0]).toBe(true);
    }
  });
});

describe('Health and Your data', () => {
  it('Health shows the sorter; nothing on either page is about text from earlier versions', async () => {
    const html = await page('/app/health');
    expect(html).toContain('<h2>Sorting</h2>');
    expect(html).toMatch(/<span class="pill( alert)?">(not )?working<\/span>/);
    expect(html).toContain('Waiting for your browser to send again');
    expect(html).toContain('data-job="sort"');
    expect(html).not.toMatch(/data-job="label-(submit|poll)"|Label batches|Old post text/);
    expect(await page('/app/data')).not.toMatch(/Old post text|purge/);
    expect(SCRIPT).not.toMatch(/purge-text|\b(confirm|prompt|alert)\(/);
    expect((await handleRequest(apiReq('/api/purge-text', 'POST', { confirm: 'delete post text' }), t.env)).status).toBe(404);
  });
});
