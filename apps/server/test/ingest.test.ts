import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { ingestRecords, validateRecord } from '../src/ingest';
import { saveSettings } from '../src/settings';
import { createMachineToken } from '../src/tokens';
import { type TestEnv, item, makeEnv, req, span, visit } from './helpers';

let t: TestEnv;
let token: string;
beforeAll(async () => {
  t = await makeEnv();
  token = (await createMachineToken(t.env, 'test', 'ingest')).token;
});
afterAll(() => t.dispose());

const NOW = Date.UTC(2026, 11, 16, 12, 0);
const post = (records: unknown[], extra: Record<string, unknown> = {}) =>
  handleRequest(req('/ingest', { method: 'POST', token, body: JSON.stringify({ records, ...extra }) }), t.env);

describe('validation (spec/records.md § Validation)', () => {
  it('accepts well-formed records of all three types', () => {
    for (const r of [visit(), item(), span()]) expect(validateRecord(r, NOW).ok).toBe(true);
  });

  it.each([
    ['unknown type', { type: 'page' }, 'unknown_type'],
    ['newer schema', { schema_version: 2 }, 'unsupported_schema_version'],
    ['bad enum', { page_type: 'blog' }, 'unknown_page_type'],
    ['bad arrival', { arrival: 'maybe' }, 'unknown_arrival'],
    ['non-string tz', { tz: 42 }, 'invalid_tz'],
    ['title over cap', { title: 'x'.repeat(301) }, 'text_over_cap:title'],
    ['excerpt over cap', { excerpt: 'x'.repeat(501) }, 'text_over_cap:excerpt'],
    ['future timestamp', { started_at: NOW + 8 * 86_400_000, last_heartbeat_at: NOW + 8 * 86_400_000 }, 'timestamp_in_future'],
    ['non-http url', { url: 'javascript:alert(1)' }, 'invalid_url'],
  ])('rejects a visit with %s', (_label, over, reason) => {
    const r = validateRecord(visit(over), NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe(reason);
  });

  it('rejects item text over 4,000 characters and unknown kinds', () => {
    const a = validateRecord(item({ text: 'y'.repeat(4001) }), NOW);
    expect(a.ok || a.reason).toBe('text_over_cap:text');
    const b = validateRecord(item({ kind: 'meme' }), NOW);
    expect(b.ok || b.reason).toBe('unknown_kind');
  });

  it('drops text from blocked items (D-2)', () => {
    const r = validateRecord(item({ blocked_by: 'hideReels', text: 'secret', dwell_ms: 500 }), NOW);
    expect(r.ok && r.record.type === 'item' && r.record.text).toBe(null);
    expect(r.ok && r.record.type === 'item' && r.record.dwell_ms).toBe(0);
  });

  it('corrects device clock skew larger than 2 minutes', () => {
    const skew = 10 * 60_000;
    const r = validateRecord(visit({ started_at: NOW - 1000 }), NOW, skew);
    expect(r.ok && r.record.type === 'visit' && r.record.started_at).toBe(NOW - 1000 + skew);
  });

  it('reports rejected records per record, not per batch', async () => {
    const res = await post([visit(), { type: 'visit' }, item({ kind: 'nope' })]);
    const body = (await res.json()) as { accepted: number; rejected: { reason: string }[] };
    expect(res.status).toBe(200);
    expect(body.accepted).toBe(1);
    expect(body.rejected.map((r) => r.reason).sort()).toEqual(['invalid_schema_version', 'unknown_kind']);
  });

  it('413 for more than 500 records, 400 for a non-array body, 401 without a token', async () => {
    expect((await post(Array.from({ length: 501 }, () => ({})))).status).toBe(413);
    expect((await handleRequest(req('/ingest', { method: 'POST', token, body: '{"records":5}' }), t.env)).status).toBe(400);
    expect((await handleRequest(req('/ingest', { method: 'POST', body: '{"records":[]}' }), t.env)).status).toBe(401);
  });
});

describe('upsert merge rules (spec/records.md table)', () => {
  it('visit: numeric max, ended_at max, read_state recomputed, text latest non-empty, first non-unknown arrival', async () => {
    const v = visit({
      url: 'https://read.example.org/essay', domain: 'read.example.org', page_type: 'article', word_count: 2300,
      arrival: 'unknown', title: 'First title', excerpt: 'First excerpt', engaged_ms: 100_000, max_scroll_pct: 50,
    });
    const s = v.started_at as number;
    await saveSettings(t.env.DB, { text_policy: { default: 'title_only', domains: { 'read.example.org': 'full' } } });
    await ingestRecords(t.env, [v], { tokenId: null, now: NOW });
    // Later heartbeat: bigger numbers, new title, arrival becomes known.
    await ingestRecords(t.env, [{ ...v, last_heartbeat_at: s + 600_000, engaged_ms: 420_000, max_scroll_pct: 90, title: 'Second title', excerpt: '', arrival: 'chosen', ended_at: s + 600_000 }], { tokenId: null, now: NOW });
    // A stale resend arrives out of order: smaller numbers, older heartbeat, different arrival.
    await ingestRecords(t.env, [{ ...v, last_heartbeat_at: s + 120_000, engaged_ms: 50_000, max_scroll_pct: 20, title: 'Stale title', arrival: 'served', ended_at: s + 120_000 }], { tokenId: null, now: NOW });
    const row = await t.env.DB.prepare('SELECT * FROM visit WHERE id = ?').bind(v.id).first<Record<string, unknown>>();
    expect(row).toMatchObject({
      engaged_ms: 420_000,
      max_scroll_pct: 90,
      last_heartbeat_at: s + 600_000,
      ended_at: s + 600_000,
      title: 'Second title',
      excerpt: 'First excerpt',
      arrival: 'chosen',
      // 2300 words / 230 wpm = 10 min expected; 7 min engaged ≥ 60% and scroll 90 ≥ 75 → read.
      read_state: 'read',
    });
  });

  it('item: dwell/visibility max, first_seen min, latest non-none action, seen never turns back into blocked', async () => {
    const base = item({ visit_id: 'VMERGE0000000000000000001', platform_item_id: '777', dwell_ms: 2000, max_visible_pct: 40, first_seen_at: Date.UTC(2026, 11, 14, 9, 5), action: 'none' });
    await ingestRecords(t.env, [base], { tokenId: null, now: NOW });
    await ingestRecords(t.env, [{ ...base, id: 'OTHERID', dwell_ms: 1000, max_visible_pct: 80, first_seen_at: Date.UTC(2026, 11, 14, 9, 2), action: 'like' }], { tokenId: null, now: NOW });
    await ingestRecords(t.env, [{ ...base, action: 'none', blocked_by: 'filterX', text: undefined }], { tokenId: null, now: NOW });
    const rows = await t.env.DB.prepare(`SELECT * FROM item WHERE visit_id = ? AND platform_item_id = '777'`).bind(base.visit_id).all<Record<string, unknown>>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]).toMatchObject({
      id: base.id,
      dwell_ms: 2000,
      max_visible_pct: 80,
      first_seen_at: Date.UTC(2026, 11, 14, 9, 2),
      action: 'like',
      blocked_by: null,
      // The words of a post are never stored; only that there were some.
      has_text: 1,
    });
  });

  it('item: a blocked item that is later seen becomes seen', async () => {
    const b = item({ visit_id: 'VBLOCK0000000000000000001', platform_item_id: '888', blocked_by: 'hideAds', text: undefined, dwell_ms: 0 });
    await ingestRecords(t.env, [b], { tokenId: null, now: NOW });
    await ingestRecords(t.env, [{ ...b, blocked_by: undefined, text: 'now visible', dwell_ms: 1500 }], { tokenId: null, now: NOW });
    const row = await t.env.DB.prepare(`SELECT blocked_by, has_text, dwell_ms FROM item WHERE platform_item_id = '888'`).first();
    expect(row).toEqual({ blocked_by: null, has_text: 1, dwell_ms: 1500 });
  });

  it('focus_span: duplicates are ignored', async () => {
    const s = span({ id: 'SPANDUP000000000000000001' });
    await ingestRecords(t.env, [s, s], { tokenId: null, now: NOW });
    await ingestRecords(t.env, [{ ...s, ended_at: (s.ended_at as number) + 999_999 }], { tokenId: null, now: NOW });
    const rows = await t.env.DB.prepare(`SELECT ended_at FROM focus_span WHERE id = ?`).bind(s.id).all();
    expect(rows.results).toEqual([{ ended_at: s.ended_at }]);
  });

  it('keeps the FTS index in sync with upserts', async () => {
    const v = visit({ url: 'https://fts.example.net/x', domain: 'fts.example.net', title: 'Platypus facts' });
    await ingestRecords(t.env, [v], { tokenId: null, now: NOW });
    await ingestRecords(t.env, [{ ...v, title: 'Echidna facts', last_heartbeat_at: (v.last_heartbeat_at as number) + 1 }], { tokenId: null, now: NOW });
    const q = (w: string) => t.env.DB.prepare(`SELECT count(*) AS n FROM visit_fts WHERE visit_fts MATCH ?`).bind(w).first<{ n: number }>();
    expect((await q('platypus'))!.n).toBe(0);
    expect((await q('echidna'))!.n).toBe(1);
  });

  it('applies server-side text policy and exclusions for stale device settings', async () => {
    await handleRequest(
      req('/api/settings', { method: 'PUT', body: JSON.stringify({ exclusions: { extra_hosts: ['secret.example'], allowed_hosts: [] }, text_policy: { default: 'full', domains: { 'quiet.example': 'none' } } }), headers: { Origin: 'http://localhost:8787' } }),
      t.env
    );
    const res = await ingestRecords(t.env, [visit({ url: 'https://secret.example/x', domain: 'secret.example' }), visit({ url: 'https://quiet.example/y', domain: 'quiet.example', title: 'Private-ish', excerpt: 'more' })], { tokenId: null, now: NOW });
    expect(res.rejected.map((r) => r.reason)).toEqual(['excluded']);
    const row = await t.env.DB.prepare(`SELECT title, excerpt FROM visit WHERE domain = 'quiet.example'`).first();
    expect(row).toEqual({ title: '', excerpt: '' });
  });
});

describe('tombstones win', () => {
  it('drops records covered by a tombstone, and items of a forgotten visit', async () => {
    const at = Date.UTC(2026, 11, 15);
    await t.env.DB.batch([
      t.env.DB.prepare(`INSERT INTO deletion (target_type, target, at) VALUES ('domain', 'gone.example', ?)`).bind(at),
      t.env.DB.prepare(`INSERT INTO deletion (target_type, target, at) VALUES ('account', 'x:mallory_test', ?)`).bind(at),
      t.env.DB.prepare(`INSERT INTO deletion (target_type, target, at) VALUES ('day', '2026-12-10', ?)`).bind(at),
    ]);
    const v = visit({ url: 'https://www.gone.example/p', domain: 'sub.gone.example', started_at: Date.UTC(2026, 11, 14, 8), last_heartbeat_at: Date.UTC(2026, 11, 14, 8, 1) });
    const after = visit({ url: 'https://gone.example/new', domain: 'gone.example', started_at: Date.UTC(2026, 11, 15, 10), last_heartbeat_at: Date.UTC(2026, 11, 15, 10, 1) });
    const res = await ingestRecords(
      t.env,
      [
        v,
        item({ visit_id: v.id, platform_item_id: 'g1' }),
        span({ visit_id: v.id }),
        item({ author: 'mallory_test', platform_item_id: 'm1' }),
        visit({ started_at: Date.UTC(2026, 11, 10, 12), last_heartbeat_at: Date.UTC(2026, 11, 10, 12, 1) }),
        after,
      ],
      { tokenId: null, now: NOW }
    );
    expect(res.accepted).toBe(1);
    expect(res.rejected.every((r) => r.reason === 'deleted')).toBe(true);
    expect(res.rejected).toHaveLength(5);
    // The dropped visit is remembered: its late items are dropped too.
    const late = await ingestRecords(t.env, [item({ visit_id: v.id, platform_item_id: 'g2' })], { tokenId: null, now: NOW });
    expect(late.rejected[0]?.reason).toBe('deleted');
  });
});
