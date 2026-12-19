// 0.1.8: bookmarks. A save arrives as an item record with saved_at and url.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { ingestRecords } from '../src/ingest';
import { mcpTools } from '../src/mcp-tools';
import { type Settings, saveSettings } from '../src/settings';
import { type TestEnv, item, makeEnv, req, visit } from './helpers';

let t: TestEnv;
beforeAll(async () => {
  t = await makeEnv();
});
afterAll(() => t.dispose());
const now = Date.UTC(2026, 11, 19, 12, 0);
const resetSettings = (over: Record<string, unknown> = {}) =>
  saveSettings(t.env.DB, { exclusions: { extra_hosts: [], allowed_hosts: [] }, text_policy: { default: 'title_only', domains: {} }, ...over } as Partial<Settings>);
const row = (pid: string) =>
  t.env.DB.prepare('SELECT action, saved_at, url FROM item WHERE platform_item_id = ? ORDER BY rid DESC LIMIT 1').bind(pid).first<{ action: string; saved_at: number | null; url: string | null }>();

describe('bookmarks', () => {
  it('stores the save time and the link; keeps the first save time; drops off-site links', async () => {
    await resetSettings();
    const v = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home' });
    const saved = now - 60_000;
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'x', platform_item_id: '111', action: 'save', saved_at: saved, url: 'https://x.com/someone/status/111' })], { tokenId: null, now });
    expect(await row('111')).toEqual({ action: 'save', saved_at: saved, url: 'https://x.com/someone/status/111' });
    // A later heartbeat for the same item (no save fields) keeps them.
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '111', action: 'save', dwell_ms: 9000 })], { tokenId: null, now });
    expect(await row('111')).toMatchObject({ saved_at: saved, url: 'https://x.com/someone/status/111' });
    // A link to another site is dropped; the save stays.
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '222', action: 'save', saved_at: now, url: 'https://evil.example/x.com/status/222' })], { tokenId: null, now });
    expect(await row('222')).toMatchObject({ saved_at: now, url: null });
  });

  it('follows text settings: no link when the site is set to none', async () => {
    await resetSettings({ text_policy: { default: 'title_only', domains: { 'instagram.com': 'none' } } });
    const v = visit({ url: 'https://www.instagram.com/', domain: 'www.instagram.com', page_type: 'feed', surface: 'instagram:home' });
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'instagram', platform_item_id: 'Cabc123', action: 'save', saved_at: now, url: 'https://www.instagram.com/p/Cabc123/' })], { tokenId: null, now });
    expect(await row('Cabc123')).toMatchObject({ saved_at: now, url: null });
  });

  it('lists each saved post once, newest save first, with paging (MCP bookmarks)', async () => {
    await resetSettings();
    const tools = mcpTools(t.env);
    const v1 = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home' });
    const v2 = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', started_at: now - 1000 });
    await ingestRecords(t.env, [
      v1, v2,
      item({ visit_id: v1.id, platform: 'x', platform_item_id: '333', action: 'save', saved_at: now - 5000, url: 'https://x.com/a/status/333', text: 'older save' }),
      // The same post saved again on another visit: listed once, at its latest save.
      item({ visit_id: v2.id, platform: 'x', platform_item_id: '333', action: 'save', saved_at: now - 100, url: 'https://x.com/a/status/333', text: 'older save' }),
      item({ visit_id: v1.id, platform: 'x', platform_item_id: '444', action: 'save', saved_at: now - 2000, url: 'https://x.com/b/status/444' }),
      item({ visit_id: v1.id, platform: 'x', platform_item_id: '555', action: 'like' }),
    ], { tokenId: null, now });
    const all = await tools.bookmarks({ platform: 'x', limit: 200 });
    const ids = all.bookmarks.map((b) => b.platform_item_id);
    expect(ids.filter((i) => i === '333')).toHaveLength(1);
    expect(ids).not.toContain('555');
    expect(ids.indexOf('333')).toBeLessThan(ids.indexOf('444'));
    const p1 = await tools.bookmarks({ platform: 'x', limit: 1 });
    const p2 = await tools.bookmarks({ platform: 'x', limit: 1, cursor: p1.next_cursor! });
    expect(p2.bookmarks[0]?.platform_item_id).not.toBe(p1.bookmarks[0]?.platform_item_id);
  });

  it('shows saved posts on the dashboard Bookmarks page, escaped, with links only to the post', async () => {
    await resetSettings();
    const v = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home' });
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'x', platform_item_id: '777', author: 'writer', text: '<b>bold</b> claim', action: 'save', saved_at: now, url: 'https://x.com/writer/status/777' })], { tokenId: null, now });
    const html = await (await handleRequest(req('/app/bookmarks?platform=x'), t.env)).text();
    expect(html).toContain('&#60;b&#62;bold&#60;/b&#62; claim');
    expect(html).not.toContain('<b>bold</b>');
    expect(html).toContain('href="https://x.com/writer/status/777"');
    expect(html).toContain('<a href="/app/bookmarks" aria-current="page">Bookmarks</a>');
    const empty = await (await handleRequest(req(`/app/bookmarks?after=${encodeURIComponent(btoa('0:0'))}`), t.env)).text();
    expect(empty).toContain('No more bookmarks.');
  });
});
