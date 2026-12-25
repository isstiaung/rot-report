// Regression tests for the 2026-12-18 adversarial review: privacy promises and counts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pollBatches, submitLabelBatch } from '../src/ai';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { ingestRecords, validateRecord } from '../src/ingest';
import { applyRulesAndLists } from '../src/labels';
import { computePanels, narrativeFacts } from '../src/panels';
import { DEFAULT_SETTINGS, type Settings, loadSettings, saveSettings } from '../src/settings';
import { type TestEnv, apiReq, item, makeEnv, span, visit } from './helpers';

let t: TestEnv;
beforeAll(async () => {
  t = await makeEnv();
});
afterAll(() => t.dispose());
const now = Date.UTC(2026, 11, 14, 12, 0);
const resetSettings = (over: Record<string, unknown> = {}) =>
  saveSettings(t.env.DB, { exclusions: { extra_hosts: [], allowed_hosts: [] }, text_policy: { default: 'title_only', domains: {} }, ...over } as Partial<Settings>);

describe('server privacy floor', () => {
  it('keeps the excerpt of an article (same text rule as core: articles and adapter sites are full)', async () => {
    await resetSettings();
    const v = visit({ url: 'https://blog.example.org/post', domain: 'blog.example.org', page_type: 'article', word_count: 900, excerpt: 'An excerpt.' });
    const other = visit({ url: 'https://blog.example.org/about', domain: 'blog.example.org', page_type: 'other', excerpt: 'Not an article.' });
    await ingestRecords(t.env, [v, other], { tokenId: null, now });
    const a = await t.env.DB.prepare('SELECT excerpt FROM visit WHERE id = ?').bind(v.id).first<{ excerpt: string }>();
    const b = await t.env.DB.prepare('SELECT excerpt FROM visit WHERE id = ?').bind(other.id).first<{ excerpt: string }>();
    expect(a?.excerpt).toBe('An excerpt.');
    expect(b?.excerpt).toBe('');
  });

  it('rejects the items and spans of an excluded site, in the same batch or later', async () => {
    await resetSettings({ exclusions: { extra_hosts: ['secret.example'], allowed_hosts: [] } });
    const v = visit({ url: 'https://secret.example/feed', domain: 'secret.example', page_type: 'feed' });
    const it1 = item({ visit_id: v.id, platform_item_id: 'sec1', text: 'private post text', author: 'secretfriend' });
    const sp = span({ visit_id: v.id });
    const r = await ingestRecords(t.env, [v, it1, sp], { tokenId: null, now });
    expect(r.rejected.map((x) => x.reason)).toEqual(['excluded', 'excluded', 'excluded']);
    expect(await t.env.DB.prepare("SELECT 1 FROM item WHERE platform_item_id = 'sec1'").first()).toBeNull();
    expect(await t.env.DB.prepare('SELECT 1 FROM focus_span WHERE visit_id = ?').bind(v.id).first()).toBeNull();

    // A visit stored before the site was excluded: its later items are refused too.
    await resetSettings();
    const v2 = visit({ url: 'https://later.example/feed', domain: 'later.example', page_type: 'feed' });
    await ingestRecords(t.env, [v2], { tokenId: null, now });
    await resetSettings({ exclusions: { extra_hosts: ['later.example'], allowed_hosts: [] } });
    const r2 = await ingestRecords(t.env, [item({ visit_id: v2.id, platform_item_id: 'late1' })], { tokenId: null, now });
    expect(r2.rejected[0]?.reason).toBe('excluded');

    // An item whose visit never arrived falls back to its platform's host.
    await resetSettings({ exclusions: { extra_hosts: ['x.com'], allowed_hosts: [] } });
    const r3 = await ingestRecords(t.env, [item({ visit_id: 'NEVERARRIVED00000000000001', platform: 'x', platform_item_id: 'orph' })], { tokenId: null, now });
    expect(r3.rejected[0]?.reason).toBe('excluded');
  });

  it('applies text policy to feed items: none drops text and author; default keeps adapter text', async () => {
    await resetSettings({ text_policy: { default: 'title_only', domains: { 'instagram.com': 'none' } } });
    const v = visit({ url: 'https://www.instagram.com/', domain: 'www.instagram.com', page_type: 'feed', surface: 'instagram:home' });
    const ig = item({ visit_id: v.id, platform: 'instagram', platform_item_id: 'ig1', text: 'caption', author: 'friend' });
    const x = item({ visit_id: 'NEVERARRIVED00000000000002', platform: 'x', platform_item_id: 'x1', text: 'a post' });
    await ingestRecords(t.env, [v, ig, x], { tokenId: null, now });
    const a = await t.env.DB.prepare("SELECT text, author FROM item WHERE platform_item_id = 'ig1'").first<{ text: string | null; author: string | null }>();
    const b = await t.env.DB.prepare("SELECT text FROM item WHERE platform_item_id = 'x1'").first<{ text: string | null }>();
    expect(a).toEqual({ text: null, author: null });
    expect(b?.text).toBe('a post');
  });

  it('keeps a record whose time zone the runtime does not know', () => {
    const r = validateRecord(visit({ tz: 'Etc/Unknown', utc_offset_min: 300 }), now);
    expect(r.ok && r.record.tz).toBe('Etc/GMT-5');
    const r2 = validateRecord(visit({ tz: 'Etc/Unknown', utc_offset_min: 330 }), now);
    expect(r2.ok && r2.record.tz).toBe('UTC');
  });
});

describe('what is sent to Claude', () => {
  it('a category switched off also holds back feed items from that site', async () => {
    await resetSettings({ ai: { categories_off: ['social'] } });
    const s = await loadSettings(t.env.DB);
    const n2 = Date.now();
    const v = visit({ url: 'https://x.com/home', domain: 'x.com', page_type: 'feed', surface: 'x:for_you', started_at: n2 - 3600_000, last_heartbeat_at: n2 - 3500_000 });
    const it1 = item({ visit_id: v.id, platform_item_id: 'soc1', text: 'a social post I never wanted sent', first_seen_at: n2 - 3550_000 });
    await ingestRecords(t.env, [v, it1], { tokenId: null, now: n2 });
    await applyRulesAndLists(t.env.DB, s);
    let sent: { params: { messages: { content: unknown }[] } }[] = [];
    const client = {
      createBatch: async (reqs: typeof sent) => {
        sent = reqs;
        return { id: 'b1' };
      },
      retrieveBatch: async () => ({ processing_status: 'in_progress' }),
      batchResults: async function* () {},
      createNarrative: async () => {
        throw new Error('unused');
      },
    };
    await submitLabelBatch(t.env, s, { now: n2, client: client as never });
    expect(sent.some((q) => String(q.params.messages[0]?.content).includes('never wanted sent'))).toBe(false);
  });

  it('the weekly summary never names a site with text policy none or an excluded site', () => {
    const s = { ...structuredClone(DEFAULT_SETTINGS), text_policy: { default: 'title_only', domains: { 'private-clinic.example': 'none' } } } as Settings;
    s.exclusions.extra_hosts = ['hidden.example'];
    const row = (domain: string) => ({ id: domain, device_id: 'd', domain, url: `https://${domain}/`, page_type: 'other', arrival: 'unknown', surface: null, started_at: Date.UTC(2026, 11, 8, 10), end_at: Date.UTC(2026, 11, 8, 11), engaged_ms: 3600_000, read_state: 'n/a', word_count: 0, published_ms: null, tz: 'UTC', local_day: '2026-12-08', category: null, quality: null, valued: null, topics: null });
    const p = computePanels(s, '2026-12-07', { visits: [row('private-clinic.example'), row('hidden.example'), row('fine.example')] as never, priorVisits: [], spans: [], items: { by_arrival: [], unique_items: 0, accounts: [], topics: [], labeled: 0, seen: 0 }, deviceNames: {} } as never, Date.UTC(2026, 11, 15));
    expect(narrativeFacts(p, s).top_sites).toEqual(['fine.example']);
  });
});

describe('counts', () => {
  it('tabs that were never looked at are not checks or sources', () => {
    const s = structuredClone(DEFAULT_SETTINGS);
    const mk = (i: number) => ({ id: 'v' + i, device_id: 'd', domain: 'bbc.com', url: 'https://bbc.com/news', page_type: 'other', arrival: 'unknown', surface: null, started_at: Date.UTC(2026, 11, 8, 8) + i * 600_000, end_at: Date.UTC(2026, 11, 8, 8) + i * 600_000 + 15_000, engaged_ms: 0, read_state: 'n/a', word_count: 0, published_ms: null, tz: 'UTC', local_day: '2026-12-08', category: 'news', quality: null, valued: null, topics: null });
    const p = computePanels(s, '2026-12-07', { visits: Array.from({ length: 50 }, (_, i) => mk(i)) as never, priorVisits: [], spans: [], items: { by_arrival: [], unique_items: 0, accounts: [], topics: [], labeled: 0, seen: 0 }, deviceNames: {} } as never, Date.UTC(2026, 11, 15));
    expect(p.checking.checks).toBe(0);
    expect(p.headline.distinct_sources).toBe(0);
  });
});

describe('forget', () => {
  it('replaces every backup with a fresh one that no longer has the forgotten data', async () => {
    await resetSettings();
    for (const key of ['weekly/rotreport-2026-11-30.sql.gz', 'weekly/rotreport-2026-12-07.sql.gz']) await t.env.BACKUPS!.put(key, 'old copy with forgotten.example');
    const v = visit({ url: 'https://forgotten.example/a', domain: 'forgotten.example', title: 'Something private' });
    await ingestRecords(t.env, [v], { tokenId: null, now });
    const res = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'forgotten.example', stop_recording: false }), t.env);
    expect(res.status).toBe(200);
    const keys = (await t.env.BACKUPS!.list({ prefix: 'weekly/' })).objects.map((o) => o.key);
    expect(keys).toHaveLength(1);
    const obj = await t.env.BACKUPS!.get(keys[0]!);
    const sql = await new Response(obj!.body.pipeThrough(new DecompressionStream('gzip'))).text();
    // The tombstone (the record that this site was forgotten) stays; the data itself is gone.
    expect(sql).not.toContain('Something private');
    expect(sql).not.toContain('https://forgotten.example/a');
  });

  it('the old backups are gone when the request answers, even if the fresh backup never finishes', async () => {
    await resetSettings();
    const old = ['weekly/rotreport-2026-11-30.sql.gz', 'weekly/rotreport-2026-12-07.sql.gz'];
    for (const key of old) await t.env.BACKUPS!.put(key, 'old copy with gone.example');
    await t.env.DB.prepare("INSERT OR REPLACE INTO job_run (job, period, started_at, finished_at) VALUES ('backup', '2026-12-14', 1, 2)").run();
    await ingestRecords(t.env, [visit({ url: 'https://gone.example/a', domain: 'gone.example' })], { tokenId: null, now });
    // A fresh backup that never completes: what a large database looks like when the platform ends the request's extra time.
    const never = { ...t.env, BACKUPS: Object.assign(Object.create(t.env.BACKUPS!), { createMultipartUpload: () => new Promise(() => {}), put: () => new Promise(() => {}) }) };
    const res = await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'gone.example', stop_recording: false }), never, { waitUntil: () => {}, passThroughOnException: () => {} } as never);
    expect(res.status).toBe(200);
    const keys = (await t.env.BACKUPS!.list({ prefix: 'weekly/' })).objects.map((o) => o.key);
    for (const key of old) expect(keys).not.toContain(key);
    // The weekly backup is due again, so the next hourly run writes one.
    expect(await t.env.DB.prepare("SELECT 1 FROM job_run WHERE job = 'backup'").first()).toBeNull();
  });

  it('a site forget also removes feed items whose visit never arrived; accounts match any case', async () => {
    await resetSettings();
    await ingestRecords(t.env, [item({ visit_id: 'ORPHANVISIT000000000000009', platform: 'x', platform_item_id: 'orph9', author: 'SpaceDesk' })], { tokenId: null, now });
    await forget(t.env.DB, 'domain', 'x.com');
    expect(await t.env.DB.prepare("SELECT 1 FROM item WHERE platform_item_id = 'orph9'").first()).toBeNull();

    await ingestRecords(t.env, [item({ visit_id: 'ORPHANVISIT000000000000010', platform: 'instagram', platform_item_id: 'case1', author: 'SpaceDesk' })], { tokenId: null, now });
    const r = await forget(t.env.DB, 'account', 'instagram:spacedesk');
    expect(r.items).toBe(1);
  });
});

describe('labeling never gets stuck', () => {
  it('gives up on an interrupted batch and on one unreadable for 2 days; other batches are still polled', async () => {
    const db = t.env.DB;
    const n0 = Date.UTC(2026, 11, 14, 12);
    await db.batch([
      db.prepare(`INSERT INTO ai_batch (id, model, status, request_count, submitted_at, est_usd) VALUES (901, 'm', 'submitting', 1, ?, 1)`).bind(n0 - 2 * 3600_000),
      db.prepare(`INSERT INTO ai_batch (id, anthropic_id, model, status, request_count, submitted_at, est_usd) VALUES (902, 'gone', 'm', 'submitted', 1, ?, 1)`).bind(n0 - 3 * 86_400_000),
      db.prepare(`INSERT INTO ai_batch (id, anthropic_id, model, status, request_count, submitted_at, est_usd) VALUES (903, 'fine', 'm', 'submitted', 1, ?, 1)`).bind(n0 - 3600_000),
      db.prepare(`INSERT INTO ai_request (batch_id, custom_id, target_type, target) VALUES (901, 'c1', 'url', 'https://a.example/1'), (902, 'c2', 'url', 'https://a.example/2')`),
      db.prepare(`INSERT INTO label (target_type, target, state, updated_at) VALUES ('url', 'https://a.example/1', 'queued', 0), ('url', 'https://a.example/2', 'queued', 0)`),
    ]);
    const seen: string[] = [];
    const client = {
      retrieveBatch: async (id: string) => {
        seen.push(id);
        if (id === 'gone') throw new Error('404 not found');
        return { processing_status: 'in_progress' };
      },
    };
    const s = await loadSettings(db);
    await pollBatches(t.env, s, { now: n0, client: client as never });
    expect(seen).toEqual(expect.arrayContaining(['gone', 'fine']));
    const rows = await db.prepare('SELECT id, status, est_usd FROM ai_batch WHERE id IN (901, 902, 903) ORDER BY id').all();
    expect(rows.results).toEqual([
      { id: 901, status: 'failed', est_usd: 0 },
      { id: 902, status: 'failed', est_usd: 0 },
      { id: 903, status: 'submitted', est_usd: 1 },
    ]);
    const labels = await db.prepare(`SELECT state FROM label WHERE target LIKE 'https://a.example/%'`).all<{ state: string }>();
    expect(labels.results.map((l) => l.state)).toEqual(['pending', 'pending']);
  });
});
