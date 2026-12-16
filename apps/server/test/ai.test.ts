import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { type AiClient, budgetState, generateNarrative, pollBatches, submitLabelBatch, usageCost } from '../src/ai';
import { ingestRecords } from '../src/ingest';
import { mergeLabel, emptyLabel } from '../src/labels';
import { type Settings, loadSettings, saveSettings } from '../src/settings';
import { type TestEnv, item, makeEnv, req, visit } from './helpers';

/** A fake Claude API: records every call, never touches the network. */
function fakeClient() {
  const batches = new Map<string, { requests: any[]; status: string; results: any[] }>();
  const created: any[][] = [];
  const narratives: any[] = [];
  let narrativeReply: any = null;
  const client: AiClient = {
    async createBatch(requests) {
      const id = `msgbatch_${batches.size + 1}`;
      batches.set(id, { requests, status: 'in_progress', results: [] });
      created.push(requests);
      return { id };
    },
    async retrieveBatch(id) {
      return { processing_status: batches.get(id)!.status };
    },
    async *batchResults(id) {
      for (const r of batches.get(id)!.results) yield r;
    },
    async createNarrative(params) {
      narratives.push(params);
      return narrativeReply;
    },
  };
  return {
    client,
    created,
    narratives,
    batches,
    end(id: string, results: any[]) {
      const b = batches.get(id)!;
      b.status = 'ended';
      b.results = results;
    },
    replyNarrative(r: any) {
      narrativeReply = r;
    },
  };
}

const usage = { input_tokens: 200, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 800 };
const message = (text: string, stop_reason = 'end_turn', model = 'claude-sonnet-5-5') => ({
  id: 'msg', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason, stop_details: null, usage,
});
const ok = (custom_id: string, label: object) => ({ custom_id, result: { type: 'succeeded', message: message(JSON.stringify(label)) } });

const NOW = Date.UTC(2026, 11, 16, 2, 0);
let t: TestEnv;
let settings: Settings;

beforeEach(async () => {
  if (t) await t.dispose();
  t = await makeEnv();
  settings = await saveSettings(t.env.DB, {
    home_tz: 'UTC',
    text_policy: { default: 'full', domains: { 'private.example': 'none' } },
    rules: [{ domain: 'shop.example', category: 'shopping' }],
    ai: { categories_off: ['shopping'] },
  });
  const records = [
    visit({ url: 'https://news.example/a', domain: 'news.example', title: 'Rates rise again', excerpt: 'Central bank moves.', page_type: 'article', started_at: NOW - 3600_000, last_heartbeat_at: NOW - 3000_000 }),
    visit({ url: 'https://private.example/b', domain: 'private.example', title: 'never sent', started_at: NOW - 3600_000, last_heartbeat_at: NOW - 3000_000 }),
    visit({ url: 'https://shop.example/c', domain: 'shop.example', title: 'Shoes', started_at: NOW - 3600_000, last_heartbeat_at: NOW - 3000_000 }),
    item({ platform_item_id: 'p1', text: 'A post about telescopes', first_seen_at: NOW - 3000_000 }),
    item({ platform_item_id: 'p2', text: 'Another post about bread', first_seen_at: NOW - 3000_000 }),
    item({ platform_item_id: 'p3', text: 'Third post', first_seen_at: NOW - 3000_000 }),
    item({ platform_item_id: 'blocked1', blocked_by: 'hideAds', text: undefined, first_seen_at: NOW - 3000_000 }),
  ];
  const r = await ingestRecords(t.env, records, { tokenId: null, now: NOW });
  expect(r.rejected).toEqual([]);
});
afterAll(() => t.dispose());

describe('nightly label batch (PRD §8)', () => {
  it('queues only sendable targets and builds Sonnet low-effort structured requests with a cached prefix', async () => {
    const f = fakeClient();
    const r = await submitLabelBatch(t.env, settings, { now: NOW, client: f.client });
    expect(r.status).toBe('submitted');
    const reqs = f.created[0]!;
    const texts = reqs.map((q) => q.params.messages[0].content as string);
    expect(reqs).toHaveLength(4); // news URL + 3 items
    expect(texts.some((x) => x.includes('never sent'))).toBe(false); // text policy none
    expect(texts.some((x) => x.includes('Shoes'))).toBe(false); // category switched off
    expect(texts.some((x) => x.includes('blocked1'))).toBe(false); // blocked item
    const p = reqs[0].params;
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.output_config.effort).toBe('low');
    expect(p.output_config.format.type).toBe('json_schema');
    expect(p.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(new Set(reqs.map((q) => q.params.system[0].text)).size).toBe(1); // identical prefix → cache hits
    expect(reqs.every((q) => /^[a-zA-Z0-9_-]{1,64}$/.test(q.custom_id))).toBe(true);
    const states = await t.env.DB.prepare(`SELECT target_type, state, state_reason, count(*) AS n FROM label WHERE target_type IN ('url','item') GROUP BY 1,2,3 ORDER BY 1,2,3`).all();
    expect(states.results).toEqual([
      { target_type: 'item', state: 'queued', state_reason: null, n: 3 },
      { target_type: 'item', state: 'skipped', state_reason: 'blocked', n: 1 },
      { target_type: 'url', state: 'queued', state_reason: null, n: 1 },
      { target_type: 'url', state: 'skipped', state_reason: 'category_off', n: 1 },
      { target_type: 'url', state: 'skipped', state_reason: 'text_policy_none', n: 1 },
    ]);
  });

  it('collects results: labels written, refusal failed, errored retried once, expired requeued, spend recorded', async () => {
    const f = fakeClient();
    await submitLabelBatch(t.env, settings, { now: NOW, client: f.client });
    const reqs = f.created[0]!;
    const byText = (s: string) => reqs.find((q) => (q.params.messages[0].content as string).includes(s))!.custom_id as string;
    f.end('msgbatch_1', [
      ok(byText('Rates rise'), { category: 'news', topics: ['economy', 'not-a-topic'], tone: 'informative', quality: 'high' }),
      { custom_id: byText('telescopes'), result: { type: 'succeeded', message: message('', 'refusal') } },
      { custom_id: byText('bread'), result: { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'boom' } } } },
      { custom_id: byText('Third post'), result: { type: 'expired' } },
    ]);
    const r = await pollBatches(t.env, settings, { now: NOW + 3600_000, client: f.client });
    expect(r).toMatchObject({ ended: 1, succeeded: 1, errored: 1, expired: 1, refused: 1 });
    const label = (target: string) => t.env.DB.prepare('SELECT * FROM label WHERE target = ?').bind(target).first<Record<string, unknown>>();
    expect(await label('https://news.example/a')).toMatchObject({ state: 'done', category: 'news', category_origin: 'ai', topics: '["economy"]', quality: 0.8, tone: 'informative' });
    expect(await label('x:p1')).toMatchObject({ state: 'failed', state_reason: 'refusal' });
    // Errored → retried once, immediately, in a retry batch holding only that target.
    expect(r.retrySubmitted?.status).toBe('submitted');
    expect(f.created[1]!.map((q) => q.params.messages[0].content)).toEqual([expect.stringContaining('bread')]);
    expect(await label('x:p2')).toMatchObject({ state: 'queued', ai_attempts: 1 });
    expect(await label('x:p3')).toMatchObject({ state: 'pending', state_reason: 'expired' });
    // A second error gives up.
    f.end('msgbatch_2', [{ custom_id: f.created[1]![0].custom_id, result: { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'boom' } } } }]);
    const r2 = await pollBatches(t.env, settings, { now: NOW + 7200_000, client: f.client });
    expect(r2.retrySubmitted).toBeUndefined();
    expect(await label('x:p2')).toMatchObject({ state: 'failed', state_reason: 'errored', ai_attempts: 2 });
    // Spend: batch price is half; succeeded + refused messages are billed.
    const spend = await t.env.DB.prepare(`SELECT sum(usd) AS usd FROM ai_usage WHERE purpose = 'label'`).first<{ usd: number }>();
    const one = usageCost(usage, settings.ai.prices['claude-sonnet-5-5']!, true);
    expect(spend!.usd).toBeCloseTo(2 * one, 10);
    // The expired one goes out with the next nightly batch.
    const next = await submitLabelBatch(t.env, settings, { now: NOW + 86_400_000, client: f.client });
    expect(next.status).toBe('submitted');
    expect(f.created[2]!.map((q) => q.params.messages[0].content)).toEqual([expect.stringContaining('Third post')]);
  });

  it('stops at the monthly budget, and the dashboard says so', async () => {
    const f = fakeClient();
    await t.env.DB.prepare(`INSERT INTO ai_usage (at, month, purpose, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, usd) VALUES (?, '2026-12', 'label', 'm', 0, 0, 0, 0, 40)`).bind(NOW).run();
    const b = await budgetState(t.env.DB, settings, NOW);
    expect(b).toMatchObject({ spent: 40, cap: 40, reached: true });
    expect((await submitLabelBatch(t.env, settings, { now: NOW, client: f.client })).status).toBe('budget_reached');
    expect(f.created).toHaveLength(0);
    const n = await generateNarrative(t.env, settings, {}, { client: f.client, now: NOW });
    expect(n.narrative).toBeNull();
    expect(n.note).toMatch(/budget/);
    expect(f.narratives).toHaveLength(0);
    const page = await (await handleRequest(req('/app'), t.env)).text();
    expect(page).toContain('monthly AI budget');
    // A new month starts fresh.
    expect((await budgetState(t.env.DB, settings, Date.UTC(2027, 0, 2))).reached).toBe(false);
  });

  it('trims a batch to what the remaining budget can pay for', async () => {
    const f = fakeClient();
    const tight = await saveSettings(t.env.DB, { ai: { monthly_budget_usd: 0.003 } });
    const r = await submitLabelBatch(t.env, tight, { now: NOW, client: f.client });
    expect(r.status).toBe('submitted');
    expect(f.created[0]!.length).toBeGreaterThan(0);
    expect(f.created[0]!.length).toBeLessThan(4);
    expect((await budgetState(t.env.DB, tight, NOW)).reserved).toBeGreaterThan(0);
  });

  it('does nothing without an API key', async () => {
    expect((await submitLabelBatch(t.env, settings, { now: NOW, client: null })).status).toBe('ai_off');
  });
});

describe('label precedence (user > rule > list > ai)', () => {
  it('a weaker layer never overwrites a stronger one; the user always wins', () => {
    let l = emptyLabel('domain', 'a.example', 0);
    l = mergeLabel(l, { category: 'news', topics: ['ai'] }, 'ai', 1);
    l = mergeLabel(l, { quality: 0.4 }, 'list', 2);
    l = mergeLabel(l, { category: 'technology' }, 'rule', 3);
    l = mergeLabel(l, { category: 'politics', quality: 0.9 }, 'ai', 4);
    expect([l.category, l.category_origin, l.quality, l.quality_origin, l.topics]).toEqual(['technology', 'rule', 0.4, 'list', '["ai"]']);
    l = mergeLabel(l, { category: 'culture' }, 'user', 5);
    l = mergeLabel(l, { category: 'science' }, 'rule', 6);
    expect([l.category, l.category_origin]).toEqual(['culture', 'user']);
    l = mergeLabel(l, { category: null }, 'user', 7);
    expect(l.category).toBeNull();
  });
});

describe('weekly narrative (Opus, one call)', () => {
  it('asks once with fallbacks + structured output, keeps exactly one question, records spend', async () => {
    const f = fakeClient();
    f.replyNarrative({
      ...message(JSON.stringify({ narrative: 'You read more long pieces than usual.', reflection_question: 'What made the long reads easier this week? And when?' }), 'end_turn', 'claude-opus-5-5'),
      usage: { ...usage, iterations: null },
    });
    const s = await loadSettings(t.env.DB);
    const n = await generateNarrative(t.env, s, { this_week: {} }, { client: f.client, now: NOW });
    expect(n.narrative).toBe('You read more long pieces than usual.');
    expect(n.question).toBe('What made the long reads easier this week?');
    const p = f.narratives[0];
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.betas).toContain('server-side-fallback-2026-07-01');
    expect(p.fallbacks).toBe('default');
    expect(p.output_config.format.type).toBe('json_schema');
    const row = await t.env.DB.prepare(`SELECT usd, model FROM ai_usage WHERE purpose = 'narrative'`).first<{ usd: number; model: string }>();
    expect(row!.usd).toBeCloseTo(usageCost(usage, s.ai.prices['claude-opus-5-5']!, false), 10);
  });

  it('a refusal leaves a descriptive note, not an error', async () => {
    const f = fakeClient();
    f.replyNarrative({ ...message('', 'refusal', 'claude-opus-5-5'), usage: { ...usage, iterations: null } });
    const n = await generateNarrative(t.env, await loadSettings(t.env.DB), {}, { client: f.client, now: NOW });
    expect(n.narrative).toBeNull();
    expect(n.note).toMatch(/declined/);
  });
});
