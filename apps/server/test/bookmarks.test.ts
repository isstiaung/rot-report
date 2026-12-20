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
  it('stores the save time and the link; a heartbeat without them keeps them; drops off-site links', async () => {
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

// Quiet Feed's Undo: the item record comes back with unsaved_at and no saved_at, and the save is withdrawn for good.
describe('undo a save', () => {
  const xVisit = (over: Record<string, unknown> = {}) => visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:home', ...over });
  const full = (pid: string) =>
    t.env.DB.prepare('SELECT action, saved_at, unsaved_at, url FROM item WHERE platform_item_id = ? ORDER BY rid DESC LIMIT 1').bind(pid).first<{ action: string; saved_at: number | null; unsaved_at: number | null; url: string | null }>();
  const listed = async (pid: string) => {
    const b = await mcpTools(t.env).bookmarks({ platform: 'x', limit: 200 });
    return b.bookmarks.some((x) => x.platform_item_id === pid);
  };
  const onPage = async (pid: string) => (await (await handleRequest(req('/app/bookmarks?platform=x'), t.env)).text()).includes(`/status/${pid}`);

  it('the migration applies: item has unsaved_at', async () => {
    const cols = await t.env.DB.prepare('PRAGMA table_info(item)').all<{ name: string; type: string }>();
    expect(cols.results.find((c) => c.name === 'unsaved_at')?.type).toBe('INTEGER');
  });

  it('validates unsaved_at like saved_at', async () => {
    const { validateRecord } = await import('../src/ingest');
    expect(validateRecord(item({ unsaved_at: now }), now)).toMatchObject({ ok: true, record: { unsaved_at: now } });
    expect(validateRecord(item({ unsaved_at: 'later' }), now).ok).toBe(false);
    expect(validateRecord(item({ unsaved_at: now + 30 * 86_400_000 }), now)).toMatchObject({ ok: false, reason: 'timestamp_in_future' });
    // A record whose save is no later than its undo carries no save.
    expect(validateRecord(item({ action: 'save', saved_at: now - 10, unsaved_at: now, url: 'https://x.com/a/status/1', platform: 'x' }), now)).toMatchObject({ ok: true, record: { saved_at: null, url: null } });
  });

  it('save then undo: gone from Bookmarks (MCP and dashboard), action back to what it was', async () => {
    await resetSettings();
    const v = xVisit();
    const saved = now - 10_000;
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'x', platform_item_id: '9001', action: 'save', saved_at: saved, url: 'https://x.com/a/status/9001' })], { tokenId: null, now });
    expect(await listed('9001')).toBe(true);
    expect(await onPage('9001')).toBe(true);
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9001', action: 'none', unsaved_at: saved + 3000 })], { tokenId: null, now });
    expect(await full('9001')).toEqual({ action: 'none', saved_at: null, unsaved_at: saved + 3000, url: null });
    expect(await listed('9001')).toBe(false);
    expect(await onPage('9001')).toBe(false);
  });

  it('undo then a stale replayed save (an old batch sent again): stays gone', async () => {
    await resetSettings();
    const v = xVisit();
    const saved = now - 20_000;
    const save = item({ visit_id: v.id, platform: 'x', platform_item_id: '9002', action: 'save', saved_at: saved, url: 'https://x.com/a/status/9002' });
    await ingestRecords(t.env, [v, save], { tokenId: null, now });
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9002', action: 'like', unsaved_at: saved + 2000 })], { tokenId: null, now });
    await ingestRecords(t.env, [save], { tokenId: null, now });
    expect(await full('9002')).toEqual({ action: 'like', saved_at: null, unsaved_at: saved + 2000, url: null });
    expect(await listed('9002')).toBe(false);
    // The undo itself sent again changes nothing.
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9002', action: 'none', unsaved_at: saved + 2000 })], { tokenId: null, now });
    expect(await full('9002')).toMatchObject({ action: 'like', saved_at: null });
  });

  it('the undo arriving before its save: the save never shows', async () => {
    await resetSettings();
    const v = xVisit();
    const saved = now - 30_000;
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'x', platform_item_id: '9003', action: 'none', unsaved_at: saved + 1000 })], { tokenId: null, now });
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9003', action: 'save', saved_at: saved, url: 'https://x.com/a/status/9003' })], { tokenId: null, now });
    expect(await full('9003')).toEqual({ action: 'none', saved_at: null, unsaved_at: saved + 1000, url: null });
    expect(await listed('9003')).toBe(false);
  });

  it('undo then a newer save: back in Bookmarks, at the new save time; an old undo replayed after it changes nothing', async () => {
    await resetSettings();
    const v = xVisit();
    const t1 = now - 40_000;
    await ingestRecords(t.env, [v, item({ visit_id: v.id, platform: 'x', platform_item_id: '9004', action: 'save', saved_at: t1, url: 'https://x.com/a/status/9004' })], { tokenId: null, now });
    const undo = item({ visit_id: v.id, platform: 'x', platform_item_id: '9004', action: 'none', unsaved_at: t1 + 1000 });
    await ingestRecords(t.env, [undo], { tokenId: null, now });
    expect(await listed('9004')).toBe(false);
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9004', action: 'save', saved_at: t1 + 2000, url: 'https://x.com/a/status/9004' })], { tokenId: null, now });
    expect(await full('9004')).toEqual({ action: 'save', saved_at: t1 + 2000, unsaved_at: t1 + 1000, url: 'https://x.com/a/status/9004' });
    expect(await listed('9004')).toBe(true);
    expect(await onPage('9004')).toBe(true);
    await ingestRecords(t.env, [undo], { tokenId: null, now });
    expect(await full('9004')).toMatchObject({ action: 'save', saved_at: t1 + 2000 });
    // A second undo, later than the re-save, takes it back again.
    await ingestRecords(t.env, [item({ visit_id: v.id, platform: 'x', platform_item_id: '9004', action: 'none', unsaved_at: t1 + 3000 })], { tokenId: null, now });
    expect(await full('9004')).toEqual({ action: 'none', saved_at: null, unsaved_at: t1 + 3000, url: null });
  });

  it('an undo takes the post back on every visit; a save after the undo counts again', async () => {
    await resetSettings();
    const v1 = xVisit();
    const v2 = xVisit({ started_at: now - 100_000 });
    const v3 = xVisit({ started_at: now - 50_000 });
    await ingestRecords(t.env, [
      v1, v2, v3,
      item({ visit_id: v1.id, platform: 'x', platform_item_id: '9005', action: 'save', saved_at: now - 90_000, url: 'https://x.com/a/status/9005' }),
      item({ visit_id: v2.id, platform: 'x', platform_item_id: '9005', action: 'save', saved_at: now - 5000, url: 'https://x.com/a/status/9005' }),
    ], { tokenId: null, now });
    await ingestRecords(t.env, [item({ visit_id: v2.id, platform: 'x', platform_item_id: '9005', action: 'none', unsaved_at: now - 4000 })], { tokenId: null, now });
    const listed = async () => (await mcpTools(t.env).bookmarks({ platform: 'x', limit: 200 })).bookmarks.filter((x) => x.platform_item_id === '9005');
    expect(await listed()).toHaveLength(0);
    // An old save from another visit arriving late (a retried batch) doesn't bring it back either.
    await ingestRecords(t.env, [item({ visit_id: v3.id, platform: 'x', platform_item_id: '9005', action: 'save', saved_at: now - 60_000, url: 'https://x.com/a/status/9005' })], { tokenId: null, now });
    expect(await listed()).toHaveLength(0);
    // Saved again after the undo, on any visit: listed, at the new save.
    await ingestRecords(t.env, [item({ visit_id: v1.id, platform: 'x', platform_item_id: '9005', action: 'save', saved_at: now - 1000, url: 'https://x.com/a/status/9005' })], { tokenId: null, now });
    const b = await listed();
    expect(b).toHaveLength(1);
    expect(b[0]!.saved_at).toBe(new Date(now - 1000).toISOString());
  });
});
