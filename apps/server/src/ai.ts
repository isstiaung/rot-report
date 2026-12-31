import Anthropic from '@anthropic-ai/sdk';
import type { Env } from './env';
import { type LabelRow, emptyLabel, getLabels, labelUpsert, labelUpsertIfRecorded, mergeLabel, ruleFor } from './labels';
import { type ModelPrice, type Settings, isNoTextHost, isUserExcluded, loadSettings, textPolicyFor } from './settings';
import { type Answer, type SortRun, type SortTarget, type SortUsage, chatJson, chatService, sortTargets, sorterStatus } from './sort';
import { localDay, monthKey } from './time';
import { batchAll } from './util';

// ------------------------------------------------------------------------------------------- client seam

type NarrativeParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type NarrativeMessage = Anthropic.Beta.Messages.BetaMessage;

/** The one Claude API call the weekly note makes. Tests pass a fake; nothing in tests reaches the real API. */
export interface AiClient {
  createNarrative(params: NarrativeParams): Promise<NarrativeMessage>;
}

export function anthropicClient(apiKey: string): AiClient {
  const client = new Anthropic({ apiKey });
  return { createNarrative: (params) => client.beta.messages.create(params) };
}

/** Overridable in tests. */
export let aiClientFactory: (env: Env) => AiClient | null = (env) =>
  env.ANTHROPIC_API_KEY ? anthropicClient(env.ANTHROPIC_API_KEY) : null;
export function setAiClientFactory(f: (env: Env) => AiClient | null) {
  aiClientFactory = f;
}

// ------------------------------------------------------------------------------------------- spend + budget

export interface UsageLike {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function priceFor(settings: Settings, model: string, fallbackModel: string): ModelPrice {
  const known = settings.ai.prices[model];
  if (known) return known;
  // A model with no price on file is priced like the most expensive one we know, so the budget cap still holds.
  const all = Object.values(settings.ai.prices);
  if (!all.length) return settings.ai.prices[fallbackModel] ?? { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 };
  return all.reduce((a, b) => (b.output > a.output ? b : a));
}

/** USD for one usage record. */
export function usageCost(u: UsageLike, p: ModelPrice): number {
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      (u.cache_creation_input_tokens ?? 0) * p.cache_write +
      (u.cache_read_input_tokens ?? 0) * p.cache_read) /
    1_000_000
  );
}

/** What the weekly notes and the sorting cost in a month (YYYY-MM, home time zone). */
export async function monthSpend(db: D1Database, month: string): Promise<number> {
  const [notes, sorting] = await db.batch<{ usd: number }>([
    db.prepare('SELECT coalesce(sum(usd), 0) AS usd FROM ai_usage WHERE month = ?').bind(month),
    db.prepare('SELECT coalesce(sum(usd), 0) AS usd FROM sort_usage WHERE day >= ? AND day <= ?').bind(`${month}-01`, `${month}-31`),
  ]);
  return (notes?.results[0]?.usd ?? 0) + (sorting?.results[0]?.usd ?? 0);
}

export interface BudgetState {
  month: string;
  spent: number;
  reserved: number;
  cap: number;
  remaining: number;
  reached: boolean;
}

export async function budgetState(db: D1Database, settings: Settings, now = Date.now()): Promise<BudgetState> {
  const month = monthKey(now, settings.home_tz);
  const spent = await monthSpend(db, month);
  const reserved = 0; // nothing runs in the background any more; kept so the pages that show it still add up
  const cap = settings.ai.monthly_budget_usd;
  return { month, spent, reserved, cap, remaining: cap - spent - reserved, reached: spent >= cap };
}

async function recordUsage(
  db: D1Database,
  settings: Settings,
  purpose: 'narrative',
  model: string,
  u: Required<{ [K in keyof UsageLike]: number }>,
  usd: number,
  ref: string,
  now = Date.now()
) {
  await db
    .prepare(
      `INSERT INTO ai_usage (at, month, purpose, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, usd, ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(now, monthKey(now, settings.home_tz), purpose, model, u.input_tokens, u.output_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens, usd, ref)
    .run();
}

// ------------------------------------------------------------------------------------------- sorting: writing answers

/**
 * Clef and the Claude models are priced, so the monthly budget holds for them; a Claude model with no price on file
 * (a dated id, or the model a refusal fell back to) is priced like the dearest one known. Other services (OpenAI,
 * Gemini, a custom one) have no price here and count as nothing: Settings and the docs say so.
 */
function sortCost(settings: Settings, u: SortUsage): number {
  const p = settings.ai.prices[u.model] ?? (u.model.startsWith('claude') ? priceFor(settings, u.model, settings.ai.label_model) : null);
  return p ? usageCost({ input_tokens: u.input_tokens, output_tokens: u.output_tokens }, p) : 0;
}

/** The category a site's pages and posts count under: its label, or, before one exists, the owner's rule for it. */
export function siteCategory(settings: Settings, domain: string | null, labelled: string | null | undefined): string | null {
  return labelled ?? (domain ? ruleFor(settings, domain)?.category ?? null : null);
}

/**
 * Did this target have a real try that failed? Yes when the sorter replied with nothing usable for it, or when it
 * was asked and errored while the sorter was plainly working (it answered others). Not when it was never reached, and
 * not during an outage: those must not use up its tries.
 */
export const failedTry = (run: SortRun, key: string) => run.unreadable.has(key) || (run.asked.has(key) && run.answers.size > 0);

/** What one sorting run used, and how it went (for the health page). No text is part of either. */
export async function recordSortRun(db: D1Database, settings: Settings, run: SortRun, now = Date.now()): Promise<void> {
  await recordSortUsage(db, settings, run.usage, now);
  const problem = run.notes.length ? [...new Set(run.notes)].join(' ').slice(0, 400) : null;
  if (!problem && !run.answers.size) return;
  await db
    .prepare(
      `INSERT INTO sort_state (id, ok_at, problem, problem_at) VALUES (1, ?1, ?2, ?3)
       ON CONFLICT(id) DO UPDATE SET ok_at = coalesce(excluded.ok_at, ok_at), problem = coalesce(excluded.problem, problem), problem_at = coalesce(excluded.problem_at, problem_at)`
    )
    .bind(run.answers.size ? now : null, problem, problem ? now : null)
    .run();
}

/** One row per day and model: sorting runs on every upload, so single calls are not worth a row each. */
export async function recordSortUsage(db: D1Database, settings: Settings, usage: SortUsage[], now = Date.now()): Promise<void> {
  const day = localDay(now, settings.home_tz);
  await batchAll(
    db,
    usage.map((u) =>
      db
        .prepare(
          `INSERT INTO sort_usage (day, model, requests, targets, input_tokens, output_tokens, usd) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(day, model) DO UPDATE SET requests = requests + excluded.requests, targets = targets + excluded.targets,
             input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens, usd = usd + excluded.usd`
        )
        .bind(day, u.model.slice(0, 120), u.requests, u.targets, u.input_tokens, u.output_tokens, sortCost(settings, u))
    )
  );
}

export interface SortWrite {
  target: SortTarget;
  existing: LabelRow | undefined;
  answer: Answer | undefined;
  /**
   * No answer: 'resend' asks the device for the words again; 'later' counts a failed try over stored text (three, then
   * it is left alone); 'wait' leaves it for the next run without counting (the sorter was down or out of time, so this
   * target may never have been tried); 'alone' is a page that failed with almost nothing else asked, so nobody can
   * say whether it or the sorter was at fault: it is not counted, but it is not asked about again for two hours.
   */
  unanswered: 'resend' | 'later' | 'alone' | 'wait';
}

/** Label rows for one sorting run. Text is not part of any of them. */
export function sortLabelStatements(db: D1Database, writes: SortWrite[], now: number, topicsNow?: string[]): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  // The sorter chose from the topics as they were when it was asked. One that was renamed or removed while it was
  // thinking is left off, so an old name never comes back onto a post.
  const kept = topicsNow ? new Set(topicsNow) : null;
  for (const w of writes) {
    let row = w.existing ?? emptyLabel(w.target.kind, w.target.key, now);
    if (w.answer && w.answer !== 'unsure') {
      row = mergeLabel(row, { category: w.answer.category, topics: kept ? w.answer.topics.filter((x) => kept.has(x)) : w.answer.topics, ...(w.answer.tone ? { tone: w.answer.tone } : {}), quality: w.answer.quality }, 'ai', now);
      row.state = 'done';
      row.state_reason = null;
    } else if (w.answer === 'unsure') {
      row = { ...row, state: 'skipped', state_reason: 'unsure', updated_at: now };
    } else {
      // Three tries over stored text, then it is left alone; a resend is bounded by the device (24 hours).
      const attempts = row.ai_attempts + (w.unanswered === 'later' ? 1 : 0);
      const reason = w.unanswered === 'resend' ? 'resend' : w.unanswered === 'alone' ? RETRY_LATER : 'retry';
      row =
        w.unanswered === 'later' && attempts >= 3
          ? { ...row, ai_attempts: attempts, state: 'failed', state_reason: 'sorter_down', updated_at: now }
          : { ...row, ai_attempts: attempts, state: 'pending', state_reason: reason, updated_at: w.unanswered === 'wait' ? row.updated_at : now };
    }
    // Only if it is still recorded: the owner may have forgotten it while the sorter was thinking.
    stmts.push(labelUpsertIfRecorded(db, row));
  }
  return stmts;
}

export const describeItem = (settings: Settings, i: { platform: string; kind: string; author: string | null; text: string }) =>
  `Feed item\nplatform: ${i.platform}\nkind: ${i.kind}\nauthor: ${(i.author ?? 'unknown').replace(/\s+/g, ' ').slice(0, 80)}\ntext: ${i.text.slice(0, settings.ai.max_chars_per_target)}`;
/** A stored page, as the sorter sees it. Its excerpt goes along only while the site's text setting still allows one. */
export const describePage = (settings: Settings, v: { domain: string; page_type: string; title: string; excerpt: string }) => {
  const excerpt = textPolicyFor(settings, v.domain, { article: v.page_type === 'article' }) === 'full' ? v.excerpt : '';
  return `Web page\ndomain: ${v.domain}\npage type: ${v.page_type}\ntitle: ${v.title.slice(0, 300)}\nexcerpt: ${excerpt.slice(0, Math.min(500, settings.ai.max_chars_per_target))}`;
};

// ------------------------------------------------------------------------------------------- sorting: stored text

export interface StoredSortResult {
  status: 'sorted' | 'nothing_to_do' | 'ai_off' | 'budget_reached';
  pages?: number;
  sorted?: number;
  expired?: number;
  problem?: string | null;
}

const STORED_PER_RUN = 120;
/** The reason on a page that failed with almost nothing else asked, and how long it then waits for its next try. */
const RETRY_LATER = 'retry_later';
const RETRY_LATER_MS = 2 * 3_600_000;
/** A device stops resending after 24 hours; a little later nothing more can arrive. */
const RESEND_GIVE_UP_MS = 26 * 3_600_000;

/**
 * Every 15 minutes: sorts the pages of ordinary websites, whose title and excerpt are kept, and gives up on posts
 * whose resend never came. Posts themselves are only ever sorted as they arrive: their words are not stored.
 */
export async function sortStored(env: Env, settings: Settings, opts: { now?: number; limit?: number; budgetMs?: number; all?: boolean } = {}): Promise<StoredSortResult> {
  const now = opts.now ?? Date.now();
  const db = env.DB;
  const expired = await db
    .prepare(`UPDATE label SET state = 'failed', state_reason = 'sorter_down', updated_at = ?1 WHERE state = 'pending' AND state_reason = 'resend' AND updated_at < ?2`)
    .bind(now, now - RESEND_GIVE_UP_MS)
    .run();
  const gaveUp = expired.meta.changes ?? 0;
  if (!sorterStatus(env, settings).ready) return { status: 'ai_off', expired: gaveUp };
  const budget = await budgetState(db, settings, now);
  if (budget.reached || budget.remaining <= 0) return { status: 'budget_reached', expired: gaveUp };

  const off = new Set(settings.ai.categories_off);
  const targets: SortTarget[] = [];
  const skip: LabelRow[] = [];

  // Feeds are described by their posts. A page waits two minutes, so its title has settled. Pages on X and Instagram
  // keep no title, so they are not found here.
  const { results: pages } = await db
    .prepare(
      `SELECT v.url, v.domain, max(v.title) AS title, max(v.excerpt) AS excerpt, max(v.page_type) AS page_type, ld.category AS dcat
       FROM visit v
       LEFT JOIN label l ON l.target_type = 'url' AND l.target = v.url
       LEFT JOIN label ld ON ld.target_type = 'domain' AND ld.target = v.domain
       WHERE v.started_at >= ? AND v.started_at <= ? AND v.page_type <> 'feed' AND (v.title <> '' OR v.excerpt <> '')
         AND (l.target IS NULL OR (l.state = 'pending' AND coalesce(l.state_reason, '') <> 'resend'
              AND NOT (coalesce(l.state_reason, '') = '${RETRY_LATER}' AND l.updated_at > ?)))
       GROUP BY v.url ORDER BY max(v.started_at) DESC LIMIT ?`
    )
    .bind(now - settings.ai.lookback_days * 86_400_000, now - 120_000, opts.all ? now + 1 : now - RETRY_LATER_MS, opts.limit ?? STORED_PER_RUN)
    .all<{ url: string; domain: string; title: string; excerpt: string; page_type: string; dcat: string | null }>();
  for (const v of pages) {
    const dcat = siteCategory(settings, v.domain, v.dcat);
    const reason = isUserExcluded(settings, v.domain) ? 'excluded' : textPolicyFor(settings, v.domain) === 'none' ? 'text_policy_none' : dcat && off.has(dcat) ? 'category_off' : isNoTextHost(v.domain) ? 'no_text' : null;
    if (reason) skip.push({ ...emptyLabel('url', v.url, now), state: 'skipped', state_reason: reason });
    else targets.push({ key: v.url, kind: 'url', description: describePage(settings, v) });
  }
  // A row that is already there (waiting) keeps whatever it holds; only its state changes.
  const before = await getLabels(db, 'url', skip.map((r) => r.target));
  await batchAll(db, skip.map((r) => labelUpsert(db, { ...(before.get(r.target) ?? r), state: 'skipped', state_reason: r.state_reason, updated_at: now })));
  if (!targets.length) return { status: 'nothing_to_do', expired: gaveUp };

  const run = await sortTargets(env, settings, targets, Date.now() + (opts.budgetMs ?? 25_000));
  // What was spent is written first, so nothing that goes wrong below can hide it from the monthly limit.
  await recordSortRun(db, settings, run, now).catch(() => {});
  // Read again after the wait: a label the user set meanwhile must win over the sorter's answer.
  const existing = await getLabels(db, 'url', targets.map((t) => t.key));
  const writes: SortWrite[] = [];
  for (const t of targets) {
    const row = existing.get(t.key);
    if (row && row.state !== 'pending') continue;
    // Asked, with at most two others, and nothing at all came back: the sorter may be down, or this page may be one
    // it always chokes on. Nobody can tell which, so it uses up no tries, but it waits two hours for the next one
    // rather than being asked about every 15 minutes for days.
    const alone = run.asked.has(t.key) && run.asked.size <= 3 && !run.answers.size;
    writes.push({ target: t, existing: row, answer: run.answers.get(t.key), unanswered: failedTry(run, t.key) ? 'later' : alone ? 'alone' : 'wait' });
  }
  await batchAll(db, sortLabelStatements(db, writes, now, (await loadSettings(db, true)).topics));
  return { status: 'sorted', pages: targets.length, sorted: run.answers.size, expired: gaveUp, problem: run.problem };
}

/** How sorting is doing, for the health page. Counts only. */
export async function sortHealth(env: Env, settings: Settings, now = Date.now()) {
  const db = env.DB;
  const [waiting, unsorted] = await db.batch<{ n: number }>([
    db.prepare(`SELECT count(*) AS n FROM label WHERE state = 'pending' AND state_reason = 'resend'`),
    db
      .prepare(
        `SELECT count(*) AS n FROM (SELECT 1 FROM item i LEFT JOIN label l ON l.target_type = 'item' AND l.target = i.platform || ':' || i.platform_item_id
         WHERE i.first_seen_at >= ? AND i.has_text = 1 AND i.blocked_by IS NULL AND l.category IS NULL GROUP BY i.platform, i.platform_item_id)`
      )
      .bind(now - 86_400_000),
  ]);
  const n = (r: D1Result<{ n: number }> | undefined) => r?.results[0]?.n ?? 0;
  // Which models did today's sorting: more than one means the chosen service was too slow or failed for some, and the
  // built-in one stepped in.
  const { results: used } = await db
    .prepare(`SELECT model, sum(targets) AS sorted FROM sort_usage WHERE day >= ? GROUP BY model ORDER BY sorted DESC`)
    .bind(localDay(now - 86_400_000, settings.home_tz))
    .all<{ model: string; sorted: number }>();
  // The last thing the sorter said. Configuration alone can't tell a revoked key or a mistyped model name.
  const state = await db.prepare(`SELECT ok_at, problem, problem_at FROM sort_state WHERE id = 1`).first<{ ok_at: number | null; problem: string | null; problem_at: number | null }>();
  const status = sorterStatus(env, settings);
  const recent = state?.problem && state.problem_at && state.problem_at > now - 86_400_000 ? { text: state.problem, at: state.problem_at } : null;
  // Its latest try failed and nothing has been sorted since: it is not working, whatever the settings say.
  const failing = !!recent && recent.at > (state?.ok_at ?? 0);
  return {
    sorter: { ...status, ready: status.ready && !failing, last_problem: recent, last_ok_at: state?.ok_at ?? null, waiting: n(waiting), unsorted_24h: n(unsorted), used },
  };
}

// ------------------------------------------------------------------------------------------- weekly narrative

export const NARRATIVE_SYSTEM = [
  'You write the weekly note for Rot Report, a personal tool that describes one person\'s information diet: what they read, watched and scrolled past this week, across their devices.',
  'You get this week\'s numbers, the same numbers for their own trailing four-week baseline (when it exists), and the goals they set for themselves.',
  '',
  'Write "narrative": three to five short sentences in plain, warm, descriptive language. Say what stood out this week compared with their own baseline and goals.',
  'Describe; never judge, praise, scold, moralize or diagnose. No "should", no "too much", no "junk", no "rot", no scores or grades. Do not invent numbers that are not in the data.',
  'When the baseline is still building (fewer than four earlier weeks), say so briefly instead of claiming trends. When coverage is partial, do not overstate classified shares.',
  'Write "reflection_question": exactly one open question, under 25 words, that invites the person to notice something about their week. It must be a single question ending with a question mark.',
].join('\n');

export const NARRATIVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['narrative', 'reflection_question'],
  properties: { narrative: { type: 'string' }, reflection_question: { type: 'string' } },
};

export interface NarrativeResult {
  narrative: string | null;
  question: string | null;
  model: string | null;
  note: string | null;
  usd: number;
}

/** Reads the model's JSON into the note and its one question. */
function readNarrative(text: string | null, model: string, usd: number): NarrativeResult {
  let parsed: { narrative?: unknown; reflection_question?: unknown } = {};
  try {
    parsed = text ? JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, '')) : {};
  } catch {
    parsed = {};
  }
  const narrative = typeof parsed.narrative === 'string' ? parsed.narrative.trim().slice(0, 2000) : null;
  let question = typeof parsed.reflection_question === 'string' ? parsed.reflection_question.trim().slice(0, 300) : null;
  // Exactly one question.
  if (question) {
    const first = question.indexOf('?');
    question = first >= 0 ? question.slice(0, first + 1) : `${question}?`;
  }
  if (!narrative || !question) return { narrative: null, question: null, model, note: 'The narrative could not be read this week.', usd };
  return { narrative, question, model, note: null, usd };
}

/**
 * One call per week (PRD §8, §10.2), with the user's own key: the OpenAI-compatible service when that is what sorts,
 * else Claude when its key is set (server-side refusal fallbacks on, "default" routing). Clef cannot write, so with no
 * key there is no note. The model gets totals, categories and topics; no post text exists to give it.
 */
export async function generateNarrative(env: Env, settings: Settings, facts: unknown, opts: { client?: AiClient | null; now?: number; ref?: string } = {}): Promise<NarrativeResult> {
  const now = opts.now ?? Date.now();
  const service = opts.client === undefined ? chatService(env, settings) : null;
  const client = opts.client !== undefined ? opts.client : aiClientFactory(env);
  if (!settings.ai.enabled || (!client && !service)) return { narrative: null, question: null, model: null, note: 'No AI key is set, so there is no written note this week.', usd: 0 };
  const budget = await budgetState(env.DB, settings, now);
  if (budget.reached || budget.remaining <= 0.5) {
    return { narrative: null, question: null, model: null, note: 'The monthly AI budget is used up, so there is no narrative this week.', usd: 0 };
  }
  const user = `This week's data (JSON):\n${JSON.stringify(facts)}`;
  if (service) {
    try {
      const reply = await chatJson(service, `${NARRATIVE_SYSTEM}\nAnswer with JSON only, in this shape: {"narrative":"...","reflection_question":"..."}`, user, 60_000);
      const u = { input_tokens: reply.input_tokens, output_tokens: reply.output_tokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      const price = settings.ai.prices[service.model];
      const usd = price ? usageCost(u, price) : 0;
      await recordUsage(env.DB, settings, 'narrative', service.model.slice(0, 120), u, usd, opts.ref ?? 'narrative', now);
      return readNarrative(reply.text, service.model, usd);
    } catch {
      return { narrative: null, question: null, model: null, note: `${service.name} could not be reached; no narrative this week.`, usd: 0 };
    }
  }
  if (!client) return { narrative: null, question: null, model: null, note: 'No AI key is set, so there is no written note this week.', usd: 0 };
  let message: NarrativeMessage;
  try {
    message = await client.createNarrative({
      model: settings.ai.narrative_model,
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: settings.ai.narrative_effort, format: { type: 'json_schema', schema: NARRATIVE_SCHEMA } },
      system: NARRATIVE_SYSTEM,
      messages: [{ role: 'user', content: user }],
    });
  } catch (e) {
    const msg = e instanceof Anthropic.APIError ? `Claude API error ${e.status ?? ''}`.trim() : 'Claude API call failed';
    return { narrative: null, question: null, model: null, note: `${msg}; no narrative this week.`, usd: 0 };
  }

  // Cost: every model that ran (the fallback chain reports per-iteration usage).
  let usd = 0;
  const totals = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const iterations = message.usage.iterations ?? [];
  const priced = iterations.filter((it): it is Extract<typeof it, { type: 'message' | 'fallback_message' }> => it.type === 'message' || it.type === 'fallback_message');
  const parts = priced.length
    ? priced.map((it) => ({ model: it.model ?? message.model, u: it }))
    : [{ model: message.model, u: message.usage }];
  for (const { model, u } of parts) {
    usd += usageCost(u, priceFor(settings, model, settings.ai.narrative_model));
    totals.input_tokens += u.input_tokens;
    totals.output_tokens += u.output_tokens;
    totals.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
    totals.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
  }
  await recordUsage(env.DB, settings, 'narrative', message.model, totals, usd, opts.ref ?? 'narrative', now);

  if (message.stop_reason === 'refusal') {
    return { narrative: null, question: null, model: message.model, note: 'The model declined to write a narrative this week.', usd };
  }
  const block = message.content.find((c) => c.type === 'text');
  return readNarrative(block && block.type === 'text' ? block.text : null, message.model, usd);
}
