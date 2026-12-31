import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { type AiClient, budgetState, generateNarrative, usageCost } from '../src/ai';
import { mergeLabel, emptyLabel } from '../src/labels';
import { type Settings, loadSettings, saveSettings } from '../src/settings';
import { setSortFetch } from '../src/sort';
import { type TestEnv, makeEnv, req } from './helpers';

/** A fake Claude API for the weekly note: records every call, never touches the network. */
function fakeClient() {
  const narratives: any[] = [];
  let narrativeReply: any = null;
  const client: AiClient = {
    async createNarrative(params) {
      narratives.push(params);
      return narrativeReply;
    },
  };
  return {
    client,
    narratives,
    replyNarrative(r: any) {
      narrativeReply = r;
    },
  };
}

const usage = { input_tokens: 200, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 800 };
const message = (text: string, stop_reason = 'end_turn', model = 'claude-sonnet-5-5') => ({
  id: 'msg', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason, stop_details: null, usage,
});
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
});
afterAll(() => t.dispose());

describe('monthly AI budget', () => {
  it('stops the weekly note at the cap, and the dashboard says so; sorting counts toward it', async () => {
    const f = fakeClient();
    await t.env.DB.prepare(`INSERT INTO ai_usage (at, month, purpose, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, usd) VALUES (?, '2026-12', 'narrative', 'm', 0, 0, 0, 0, 30)`).bind(NOW).run();
    expect(await budgetState(t.env.DB, settings, NOW)).toMatchObject({ spent: 30, cap: 40, reached: false });
    await t.env.DB.prepare(`INSERT INTO sort_usage (day, model, usd) VALUES ('2026-12-03', 'clef-2', 10)`).run();
    const b = await budgetState(t.env.DB, settings, NOW);
    expect(b).toMatchObject({ spent: 40, cap: 40, reached: true });
    const n = await generateNarrative(t.env, settings, {}, { client: f.client, now: NOW });
    expect(n.narrative).toBeNull();
    expect(n.note).toMatch(/budget/);
    expect(f.narratives).toHaveLength(0);
    const page = await (await handleRequest(req('/app'), t.env)).text();
    expect(page).toContain('monthly AI budget');
    // A new month starts fresh.
    expect((await budgetState(t.env.DB, settings, Date.UTC(2027, 0, 2))).reached).toBe(false);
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

describe('weekly narrative (one call, with your own key)', () => {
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
    expect(row!.usd).toBeCloseTo(usageCost(usage, s.ai.prices['claude-opus-5-5']!), 10);
  });

  it('a refusal leaves a descriptive note, not an error', async () => {
    const f = fakeClient();
    f.replyNarrative({ ...message('', 'refusal', 'claude-opus-5-5'), usage: { ...usage, iterations: null } });
    const n = await generateNarrative(t.env, await loadSettings(t.env.DB), {}, { client: f.client, now: NOW });
    expect(n.narrative).toBeNull();
    expect(n.note).toMatch(/declined/);
  });

  it('is written by the service that sorts when that is OpenAI, Gemini or a custom one', async () => {
    const s = await saveSettings(t.env.DB, { ai: { sorter: 'openai', sorter_model: 'model-for-test' } });
    const seen: { url: string; body: { model: string; messages: { content: string }[] } }[] = [];
    setSortFetch(async (input, init) => {
      seen.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ choices: [{ message: { content: '```json\n{"narrative":"A steady week.","reflection_question":"What would you keep"}\n```' } }], usage: { prompt_tokens: 900, completion_tokens: 80 } }), { status: 200 });
    });
    const n = await generateNarrative({ ...t.env, OPENAI_API_KEY: 'test-key' }, s, { this_week: { engaged_min: 90 } }, { now: NOW });
    setSortFetch(null);
    expect(n).toMatchObject({ narrative: 'A steady week.', question: 'What would you keep?', model: 'model-for-test' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(seen[0]!.body.messages[1]!.content).toContain('"engaged_min":90');
    expect(await t.env.DB.prepare(`SELECT model FROM ai_usage WHERE purpose = 'narrative'`).first()).toEqual({ model: 'model-for-test' });
  });

  it('with no key at all there is no note, and nothing is sent', async () => {
    const n = await generateNarrative(t.env, await loadSettings(t.env.DB), {}, { now: NOW });
    expect(n).toMatchObject({ narrative: null, model: null });
    expect(n.note).toMatch(/No AI key/);
  });
});
