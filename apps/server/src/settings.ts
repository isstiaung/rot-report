import { isValidTz } from './time';
import { sha256Hex } from './util';

/** Hard maxima (D-7). No setting can exceed them. */
export const MAX_CAPS = { item_text: 4000, excerpt: 500, title: 300 } as const;

export const CATEGORIES = [
  'news', 'social', 'technology', 'science', 'business', 'finance', 'politics', 'culture', 'entertainment',
  'sports', 'learning', 'reference', 'health', 'lifestyle', 'shopping', 'gaming', 'other',
] as const;

export const DEFAULT_TOPICS = [
  'ai', 'software', 'hardware', 'security', 'startups', 'economy', 'markets', 'personal finance', 'us politics',
  'world politics', 'climate', 'energy', 'science', 'space', 'health', 'fitness', 'food', 'travel', 'music',
  'film & tv', 'books', 'games', 'sports', 'design', 'education', 'careers', 'relationships', 'humor',
  'celebrity', 'crime', 'local news', 'history', 'philosophy', 'religion', 'parenting', 'cars', 'fashion',
  'friends & personal life', 'art & photography', 'animals', 'national politics',
];

/** The topic list before 'friends & personal life' and the three after it were added: a stored copy of it is upgraded. */
const TOPICS_BEFORE_2027 = DEFAULT_TOPICS.slice(0, 37);

/**
 * A few words on what each built-in topic covers, for the sorter. A topic the user adds has no hint and is matched by
 * its name. "national politics" is the user's own country (settings.home_country) when that is set.
 */
export const TOPIC_HINTS: Record<string, string> = {
  ai: 'Artificial intelligence, machine learning, chatbots',
  software: 'Programming, apps, developer tools',
  hardware: 'Chips, phones, computers, gadgets',
  security: 'Hacking, privacy, cyber security',
  startups: 'Founders, venture funding, new companies',
  economy: 'Jobs, inflation, growth, trade',
  markets: 'Stocks, crypto, investing, prices',
  'personal finance': 'Saving, budgeting, taxes, mortgages',
  'us politics': 'United States government, elections, parties',
  'world politics': 'International relations, wars, other countries',
  climate: 'Climate change, weather extremes, environment',
  energy: 'Oil, gas, solar, nuclear, power grids',
  science: 'Research, discoveries, biology, physics',
  space: 'Rockets, astronomy, planets',
  health: 'Medicine, illness, mental health',
  fitness: 'Exercise, training, running, gym',
  food: 'Cooking, recipes, restaurants',
  travel: 'Trips, places, flights, hotels',
  music: 'Songs, artists, concerts',
  'film & tv': 'Movies, series, actors, streaming',
  books: 'Books, authors, reading',
  games: 'Video games, board games, esports',
  sports: 'Matches, teams, athletes',
  design: 'Graphic, product and interior design, typography',
  education: 'Schools, universities, studying',
  careers: 'Jobs, hiring, workplace advice',
  relationships: 'Dating, marriage, family advice',
  humor: 'Jokes, memes, funny clips',
  celebrity: 'Famous people, gossip',
  crime: 'Crimes, courts, policing',
  'local news': 'News about one town or region',
  history: 'Past events and people',
  philosophy: 'Ideas, ethics, how to live',
  religion: 'Faith, worship, spirituality',
  parenting: 'Raising children, babies, school runs',
  cars: 'Cars, motorbikes, driving',
  fashion: 'Clothes, style, beauty',
  'friends & personal life': 'Updates from someone\'s own life: birthdays, weddings, outings, selfies',
  'art & photography': 'Paintings, illustrations, photographs shown for their own sake',
  animals: 'Pets, wildlife, nature clips',
  'national politics': 'Politics and government of the reader\'s own country',
};

/** Sites whose pages and posts never have their words stored: only sorted on arrival (docs/WHAT-IS-RECORDED.md). */
export const NO_TEXT_HOSTS = ['x.com', 'twitter.com', 'instagram.com'];
export const isNoTextHost = (domain: string) => {
  const d = domain.toLowerCase().replace(/\.+$/, '');
  return NO_TEXT_HOSTS.some((h) => d === h || d.endsWith(`.${h}`));
};

/** Which AI sorts posts and pages into a category and topic. Clef runs in the user's own Cloudflare account, no key. */
export const SORTERS = ['clef', 'claude', 'openai', 'gemini', 'custom'] as const;
export type Sorter = (typeof SORTERS)[number];
export const CLEF_MODELS = ['clef-2', 'clef', 'clef-flash'] as const;

export type TextPolicy = 'full' | 'title_only' | 'none';

export type TargetOp = '<=' | '>=';
export type Target =
  | { id: string; kind: 'category_minutes_per_day'; category: string; op: TargetOp; value: number }
  | { id: string; kind: 'domain_minutes_per_day'; domain: string; op: TargetOp; value: number }
  | { id: string; kind: 'long_reads_per_week'; op: TargetOp; value: number }
  | { id: string; kind: 'chosen_share'; op: TargetOp; value: number }
  | { id: string; kind: 'checks_per_day'; op: TargetOp; value: number }
  | { id: string; kind: 'no_feeds_before'; hour: number };

export interface ModelPrice {
  /** USD per million tokens. */
  input: number;
  output: number;
  cache_write: number;
  cache_read: number;
}

export interface Settings {
  version: number;
  home_tz: string;
  /** The user's country, in their own words ("India"). Tells the sorter what "national politics" means. May be empty. */
  home_country: string;
  thresholds: {
    idle_ms: number;
    idle_article_ms: number;
    wpm: number;
    read_time_frac: number;
    read_scroll_pct: number;
    partial_time_frac: number;
    partial_scroll_pct: number;
    seen_visible_frac: number;
    seen_after_ms: number;
    visit_close_ms: number;
    /** Server-side definitions (PRD §10.1). */
    check_gap_ms: number;
    session_gap_ms: number;
    long_read_words: number;
    min_words: number;
    late_night_start_hour: number;
    late_night_end_hour: number;
    stretch_min_ms: number;
  };
  exclusions: { extra_hosts: string[]; allowed_hosts: string[] };
  text_policy: { default: TextPolicy; domains: Record<string, TextPolicy> };
  caps: { item_text: number; excerpt: number; title: number };
  /** Domain → category rules (layer 1 of classification). Suffix match: "nytimes.com" matches "cooking.nytimes.com". */
  rules: { domain: string; category: string; topics?: string[] }[];
  topics: string[];
  goals: {
    more_of: string[];
    less_of: string[];
    targets: Target[];
  };
  ai: {
    enabled: boolean;
    /** Who sorts: Clef (default, no key) or the user's own key with Claude, OpenAI, Gemini or an OpenAI-compatible host. */
    sorter: Sorter;
    clef_model: (typeof CLEF_MODELS)[number];
    /** The model name for the openai, gemini and custom sorters (and their weekly note). Claude uses label_model. */
    sorter_model: string;
    /** The custom sorter's address, up to and including /v1 (an OpenAI-compatible chat completions host). */
    sorter_base_url: string;
    /** Clef only: a category or topic it is less sure of than this is left unsorted. */
    min_confidence: number;
    label_model: string;
    narrative_model: string;
    label_effort: 'low' | 'medium' | 'high';
    narrative_effort: 'low' | 'medium' | 'high';
    monthly_budget_usd: number;
    /** Categories never sent to a sorter (the off switches in Settings). */
    categories_off: string[];
    /** A post's text is cut here before it is sent to be sorted (cost control). */
    max_chars_per_target: number;
    /** Pages first seen longer ago than this many days are no longer sorted. */
    lookback_days: number;
    prices: Record<string, ModelPrice>;
  };
  schedule: {
    daily_hour: number;
    email_hour: number;
    email_enabled: boolean;
  };
  quotas: { records_per_day: number; bytes_per_day: number };
  canary: { drop_frac: number; window_days: number; min_engaged_min: number };
}

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  home_tz: 'UTC',
  home_country: '',
  thresholds: {
    idle_ms: 30_000,
    idle_article_ms: 90_000,
    wpm: 230,
    read_time_frac: 0.6,
    read_scroll_pct: 75,
    partial_time_frac: 0.2,
    partial_scroll_pct: 30,
    seen_visible_frac: 0.5,
    seen_after_ms: 1000,
    visit_close_ms: 1_800_000,
    check_gap_ms: 300_000,
    session_gap_ms: 300_000,
    long_read_words: 1500,
    min_words: 100,
    late_night_start_hour: 0,
    late_night_end_hour: 5,
    stretch_min_ms: 600_000,
  },
  exclusions: { extra_hosts: [], allowed_hosts: [] },
  text_policy: { default: 'title_only', domains: {} },
  caps: { ...MAX_CAPS },
  rules: [
    { domain: 'nytimes.com', category: 'news' },
    { domain: 'theguardian.com', category: 'news' },
    { domain: 'bbc.co.uk', category: 'news' },
    { domain: 'bbc.com', category: 'news' },
    { domain: 'reuters.com', category: 'news' },
    { domain: 'apnews.com', category: 'news' },
    { domain: 'washingtonpost.com', category: 'news' },
    { domain: 'cnn.com', category: 'news' },
    { domain: 'news.ycombinator.com', category: 'technology' },
    { domain: 'x.com', category: 'social' },
    { domain: 'twitter.com', category: 'social' },
    { domain: 'instagram.com', category: 'social' },
    { domain: 'reddit.com', category: 'social' },
    { domain: 'youtube.com', category: 'entertainment' },
    { domain: 'wikipedia.org', category: 'reference' },
    { domain: 'github.com', category: 'technology' },
    { domain: 'stackoverflow.com', category: 'reference' },
  ],
  topics: DEFAULT_TOPICS,
  goals: {
    more_of: [],
    less_of: [],
    targets: [
      { id: 'news-30', kind: 'category_minutes_per_day', category: 'news', op: '<=', value: 30 },
      { id: 'long-reads-3', kind: 'long_reads_per_week', op: '>=', value: 3 },
      { id: 'chosen-60', kind: 'chosen_share', op: '>=', value: 0.6 },
      { id: 'no-feeds-10', kind: 'no_feeds_before', hour: 10 },
    ],
  },
  ai: {
    enabled: true,
    sorter: 'clef',
    // The small model: on a trial of made-up posts (2026-12-30) it sorted as well as clef-2 at about a sixth of the price.
    clef_model: 'clef-flash',
    sorter_model: '',
    sorter_base_url: '',
    min_confidence: 0.4,
    label_model: 'claude-sonnet-5-5',
    narrative_model: 'claude-opus-5-5',
    label_effort: 'low',
    narrative_effort: 'medium',
    monthly_budget_usd: 40,
    categories_off: [],
    max_chars_per_target: 1500,
    lookback_days: 7,
    prices: {
      'claude-sonnet-5-5': { input: 2, output: 10, cache_write: 2.5, cache_read: 0.1 },
      'claude-sonnet-5': { input: 2, output: 10, cache_write: 2.5, cache_read: 0.2 },
      'claude-opus-5-5': { input: 4, output: 20, cache_write: 5, cache_read: 0.2 },
      'claude-opus-5': { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 },
      'claude-opus-4-8': { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 },
      'claude-haiku-5-5': { input: 0.1, output: 0.5, cache_write: 0.125, cache_read: 0.01 },
      // Cloudflare's Clef models charge for what they read and nothing for the answer.
      'clef-2': { input: 0.24, output: 0, cache_write: 0, cache_read: 0 },
      clef: { input: 0.24, output: 0, cache_write: 0, cache_read: 0 },
      'clef-flash': { input: 0.038, output: 0, cache_write: 0, cache_read: 0 },
    },
  },
  schedule: { daily_hour: 4, email_hour: 8, email_enabled: true },
  quotas: { records_per_day: 200_000, bytes_per_day: 100_000_000 },
  canary: { drop_frac: 0.5, window_days: 14, min_engaged_min: 5 },
};

// ------------------------------------------------------------------------------------------- sanitizing

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, d: number, lo = -Infinity, hi = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const str = (v: unknown, d: string, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d);
/** The longest a topic's name (or any other entry in a list of words) may be. */
export const TOPIC_NAME_MAX = 200;
const strList = (v: unknown, d: string[], max = 500) =>
  Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => (x as string).trim().slice(0, TOPIC_NAME_MAX)))].slice(0, max) : d;
const host = (h: string) => h.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
const policy = (v: unknown, d: TextPolicy): TextPolicy => (v === 'full' || v === 'title_only' || v === 'none' ? v : d);
const op = (v: unknown): TargetOp => (v === '>=' ? '>=' : '<=');

/** A stored list that is exactly the old built-in one gains the topics added since; a list the user edited is theirs. */
function upgradeTopics(topics: string[]): string[] {
  return topics.length === TOPICS_BEFORE_2027.length && topics.every((t, n) => t === TOPICS_BEFORE_2027[n]) ? [...DEFAULT_TOPICS] : topics;
}

/** An https address (http only for this machine) with no sign-in part, cut back to its path; anything else is refused. */
function baseUrl(v: unknown, d: string): string {
  if (typeof v !== 'string') return d;
  if (!v.trim()) return '';
  try {
    const u = new URL(v.trim());
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    // An address that is refused is cleared, never swapped back for the old one: post text must not keep going to a
    // service the owner just tried to replace. Settings then says no address is set.
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.username || u.password) return '';
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`.slice(0, 300);
  } catch {
    return '';
  }
}

function sanitizeTarget(t: unknown, i: number): Target | null {
  if (!isObj(t)) return null;
  const id = str(t.id, `t${i + 1}`, 40).replace(/[^a-zA-Z0-9_-]/g, '-');
  switch (t.kind) {
    case 'category_minutes_per_day':
      return { id, kind: t.kind, category: str(t.category, 'news', 40), op: op(t.op), value: num(t.value, 30, 0, 1440) };
    case 'domain_minutes_per_day':
      return { id, kind: t.kind, domain: host(str(t.domain, 'example.com')), op: op(t.op), value: num(t.value, 30, 0, 1440) };
    case 'long_reads_per_week':
      return { id, kind: t.kind, op: op(t.op ?? '>='), value: num(t.value, 3, 0, 1000) };
    case 'chosen_share': {
      let v = num(t.value, 0.6, 0, 100);
      if (v > 1) v = v / 100;
      return { id, kind: t.kind, op: op(t.op ?? '>='), value: v };
    }
    case 'checks_per_day':
      return { id, kind: t.kind, op: op(t.op), value: num(t.value, 20, 0, 1000) };
    case 'no_feeds_before':
      return { id, kind: t.kind, hour: Math.round(num(t.hour, 10, 0, 23)) };
    default:
      return null;
  }
}

/** Merges user input over defaults and clamps every value. Unknown keys are dropped. */
export function sanitizeSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const i = isObj(input) ? input : {};
  const th = isObj(i.thresholds) ? i.thresholds : {};
  const bt = base.thresholds;
  const ex = isObj(i.exclusions) ? i.exclusions : {};
  const tp = isObj(i.text_policy) ? i.text_policy : {};
  const caps = isObj(i.caps) ? i.caps : {};
  const goals = isObj(i.goals) ? i.goals : {};
  const ai = isObj(i.ai) ? i.ai : {};
  const sch = isObj(i.schedule) ? i.schedule : {};
  const q = isObj(i.quotas) ? i.quotas : {};
  const can = isObj(i.canary) ? i.canary : {};

  const domains: Record<string, TextPolicy> = {};
  const rawDomains = isObj(tp.domains) ? tp.domains : base.text_policy.domains;
  for (const [k, v] of Object.entries(rawDomains).slice(0, 2000)) {
    const h = host(k);
    if (h) domains[h] = policy(v, 'title_only');
  }

  const prices: Record<string, ModelPrice> = { ...base.ai.prices };
  if (isObj(ai.prices)) {
    for (const [model, p] of Object.entries(ai.prices)) {
      if (!isObj(p)) continue;
      prices[model] = {
        input: num(p.input, 0, 0, 1000),
        output: num(p.output, 0, 0, 1000),
        cache_write: num(p.cache_write, num(p.input, 0, 0, 1000) * 1.25, 0, 1000),
        cache_read: num(p.cache_read, num(p.input, 0, 0, 1000) * 0.1, 0, 1000),
      };
    }
  }

  const rules = Array.isArray(i.rules)
    ? i.rules
        .filter(isObj)
        .map((r) => ({
          domain: host(str(r.domain, '')),
          category: str(r.category, 'other', 40).toLowerCase(),
          ...(Array.isArray(r.topics) ? { topics: strList(r.topics, [], 5) } : {}),
        }))
        .filter((r) => r.domain)
        .slice(0, 2000)
    : base.rules;

  const targets = Array.isArray(goals.targets)
    ? (goals.targets.map(sanitizeTarget).filter(Boolean) as Target[]).slice(0, 50)
    : base.goals.targets;

  const effort = (v: unknown, d: 'low' | 'medium' | 'high') => (v === 'low' || v === 'medium' || v === 'high' ? v : d);

  return {
    version: base.version,
    home_tz: isValidTz(i.home_tz) ? (i.home_tz as string) : base.home_tz,
    home_country: typeof i.home_country === 'string' ? i.home_country.trim().slice(0, 60) : base.home_country,
    thresholds: {
      idle_ms: num(th.idle_ms, bt.idle_ms, 1000, 3_600_000),
      idle_article_ms: num(th.idle_article_ms, bt.idle_article_ms, 1000, 3_600_000),
      wpm: num(th.wpm, bt.wpm, 50, 1000),
      read_time_frac: num(th.read_time_frac, bt.read_time_frac, 0, 5),
      read_scroll_pct: num(th.read_scroll_pct, bt.read_scroll_pct, 0, 100),
      partial_time_frac: num(th.partial_time_frac, bt.partial_time_frac, 0, 5),
      partial_scroll_pct: num(th.partial_scroll_pct, bt.partial_scroll_pct, 0, 100),
      seen_visible_frac: num(th.seen_visible_frac, bt.seen_visible_frac, 0.05, 1),
      seen_after_ms: num(th.seen_after_ms, bt.seen_after_ms, 0, 60_000),
      visit_close_ms: num(th.visit_close_ms, bt.visit_close_ms, 60_000, 86_400_000),
      check_gap_ms: num(th.check_gap_ms, bt.check_gap_ms, 0, 86_400_000),
      session_gap_ms: num(th.session_gap_ms, bt.session_gap_ms, 1000, 86_400_000),
      long_read_words: num(th.long_read_words, bt.long_read_words, 100, 100_000),
      min_words: num(th.min_words, bt.min_words, 0, 10_000),
      late_night_start_hour: Math.round(num(th.late_night_start_hour, bt.late_night_start_hour, 0, 23)),
      late_night_end_hour: Math.round(num(th.late_night_end_hour, bt.late_night_end_hour, 0, 24)),
      stretch_min_ms: num(th.stretch_min_ms, bt.stretch_min_ms, 60_000, 86_400_000),
    },
    exclusions: {
      extra_hosts: strList(ex.extra_hosts, base.exclusions.extra_hosts, 2000).map(host).filter(Boolean),
      allowed_hosts: strList(ex.allowed_hosts, base.exclusions.allowed_hosts, 2000).map(host).filter(Boolean),
    },
    text_policy: { default: policy(tp.default, base.text_policy.default), domains },
    caps: {
      item_text: Math.round(num(caps.item_text, base.caps.item_text, 0, MAX_CAPS.item_text)),
      excerpt: Math.round(num(caps.excerpt, base.caps.excerpt, 0, MAX_CAPS.excerpt)),
      title: Math.round(num(caps.title, base.caps.title, 0, MAX_CAPS.title)),
    },
    rules,
    topics: upgradeTopics(strList(i.topics, base.topics, 200).map((t) => t.toLowerCase())),
    goals: {
      more_of: strList(goals.more_of, base.goals.more_of, 50).map((t) => t.toLowerCase()),
      less_of: strList(goals.less_of, base.goals.less_of, 50).map((t) => t.toLowerCase()),
      targets,
    },
    ai: {
      enabled: bool(ai.enabled, base.ai.enabled),
      sorter: (SORTERS as readonly unknown[]).includes(ai.sorter) ? (ai.sorter as Sorter) : base.ai.sorter,
      clef_model: (CLEF_MODELS as readonly unknown[]).includes(ai.clef_model) ? (ai.clef_model as (typeof CLEF_MODELS)[number]) : base.ai.clef_model,
      sorter_model: typeof ai.sorter_model === 'string' ? ai.sorter_model.trim().slice(0, 120) : base.ai.sorter_model,
      sorter_base_url: baseUrl(ai.sorter_base_url, base.ai.sorter_base_url),
      min_confidence: num(ai.min_confidence, base.ai.min_confidence, 0, 1),
      label_model: str(ai.label_model, base.ai.label_model, 80),
      narrative_model: str(ai.narrative_model, base.ai.narrative_model, 80),
      label_effort: effort(ai.label_effort, base.ai.label_effort),
      narrative_effort: effort(ai.narrative_effort, base.ai.narrative_effort),
      monthly_budget_usd: num(ai.monthly_budget_usd, base.ai.monthly_budget_usd, 0, 10_000),
      categories_off: strList(ai.categories_off, base.ai.categories_off, 100).map((c) => c.toLowerCase()),
      max_chars_per_target: Math.round(num(ai.max_chars_per_target, base.ai.max_chars_per_target, 100, MAX_CAPS.item_text)),
      lookback_days: Math.round(num(ai.lookback_days, base.ai.lookback_days, 1, 90)),
      prices,
    },
    schedule: {
      daily_hour: Math.round(num(sch.daily_hour, base.schedule.daily_hour, 0, 23)),
      email_hour: Math.round(num(sch.email_hour, base.schedule.email_hour, 0, 23)),
      email_enabled: bool(sch.email_enabled, base.schedule.email_enabled),
    },
    quotas: {
      records_per_day: Math.round(num(q.records_per_day, base.quotas.records_per_day, 100, 10_000_000)),
      bytes_per_day: Math.round(num(q.bytes_per_day, base.quotas.bytes_per_day, 100_000, 10_000_000_000)),
    },
    canary: {
      drop_frac: num(can.drop_frac, base.canary.drop_frac, 0.05, 0.95),
      window_days: Math.round(num(can.window_days, base.canary.window_days, 3, 60)),
      min_engaged_min: num(can.min_engaged_min, base.canary.min_engaged_min, 0, 600),
    },
  };
}

// ------------------------------------------------------------------------------------------- storage

/**
 * Per-request memo, keyed by the D1 binding. Settings change rarely; reads stay cheap. `fresh` skips it: another
 * instance of this Worker may have changed the settings within the last two seconds.
 */
const memo = new WeakMap<D1Database, { at: number; settings: Settings }>();

export async function loadSettings(db: D1Database, fresh = false): Promise<Settings> {
  const cached = memo.get(db);
  if (!fresh && cached && Date.now() - cached.at < 2000) return cached.settings;
  const row = await db.prepare('SELECT json, version FROM settings WHERE id = 1').first<{ json: string; version: number }>();
  let settings: Settings;
  if (!row) settings = structuredClone(DEFAULT_SETTINGS);
  else {
    let parsed: unknown = {};
    try {
      parsed = JSON.parse(row.json);
    } catch {
      parsed = {};
    }
    settings = { ...sanitizeSettings(parsed), version: row.version };
  }
  memo.set(db, { at: Date.now(), settings });
  return settings;
}

export async function saveSettings(db: D1Database, input: unknown): Promise<Settings> {
  const current = await loadSettings(db);
  const next = sanitizeSettings(input, current);
  const { version: _v, ...body } = next;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO settings (id, json, version, updated_at) VALUES (1, ?, 2, ?)
       ON CONFLICT(id) DO UPDATE SET json = excluded.json, version = settings.version + 1, updated_at = excluded.updated_at`
    )
    .bind(JSON.stringify(body), now)
    .run();
  memo.delete(db);
  return loadSettings(db);
}

/** Text policy for a domain: exact host, then parent domains, then the default. */
/**
 * Same rule as core's textPolicyFor (D-7): a per-domain policy wins (host or a parent domain); else `full` for
 * adapter sites (feed items, visits with an adapter surface) and article pages; else the settings default.
 */
export function textPolicyFor(
  settings: Settings,
  domain: string,
  kind: { adapter?: boolean; article?: boolean } = {}
): TextPolicy {
  let d = domain.toLowerCase();
  while (d) {
    const p = settings.text_policy.domains[d];
    if (p) return p;
    const dot = d.indexOf('.');
    if (dot < 0) break;
    d = d.slice(dot + 1);
  }
  if (kind.adapter || kind.article) return 'full';
  return settings.text_policy.default;
}

/** Host for a feed item whose visit the server has never seen. */
export const PLATFORM_HOSTS: Record<string, string> = { x: 'x.com', instagram: 'instagram.com', hn: 'news.ycombinator.com' };

/** What the feed sites are called on the page and in the email. */
export const PLATFORM_NAMES: Record<string, string> = { x: 'X', instagram: 'Instagram', hn: 'Hacker News', youtube: 'YouTube', reddit: 'Reddit' };
export const platformName = (platform: string) => PLATFORM_NAMES[platform] ?? `${platform.charAt(0).toUpperCase()}${platform.slice(1)}`;

/** SQL for an item's host: its visit's domain, else its platform's host. `item` and `visit` are table aliases. */
export function itemDomainSql(item = 'i', visit = 'v'): string {
  const cases = Object.entries(PLATFORM_HOSTS).map(([p, h]) => `WHEN '${p}' THEN '${h}'`).join(' ');
  return `coalesce(${visit}.domain, CASE ${item}.platform ${cases} END)`;
}

/** May this post's text go to a sorter? Same checks as pages: exclusions, text policy, categories switched off. */
export function itemSendable(settings: Settings, domain: string | null, dcat: string | null): string | null {
  if (domain && isUserExcluded(settings, domain)) return 'excluded';
  if (domain && textPolicyFor(settings, domain, { adapter: true }) !== 'full') return 'text_policy';
  if (dcat && settings.ai.categories_off.includes(dcat)) return 'category_off';
  return null;
}

/** Platforms whose item "author" is a poster, not a source (HN submitters and commenters). */
export const NON_SOURCE_PLATFORMS = ['hn'];

export function domainMatches(domain: string, target: string): boolean {
  return domain === target || domain.endsWith(`.${target}`);
}

/** The user's "never record" list, minus hosts they allowed back. */
export function isUserExcluded(settings: Settings, domain: string): boolean {
  return (
    settings.exclusions.extra_hosts.some((h) => domainMatches(domain, h)) &&
    !settings.exclusions.allowed_hosts.some((h) => domainMatches(domain, h))
  );
}

// ------------------------------------------------------------------------------------------- device view

export interface Tombstone {
  target_type: 'visit' | 'domain' | 'account' | 'day' | 'all';
  target: string;
  at: number;
}

export async function listTombstones(db: D1Database): Promise<Tombstone[]> {
  const { results } = await db
    .prepare('SELECT target_type, target, at FROM deletion ORDER BY id')
    .all<Tombstone>();
  return results;
}

/** spec/api.md DeviceSettings. Everything a device needs and nothing it shouldn't have. */
export async function deviceSettings(db: D1Database) {
  const s = await loadSettings(db);
  const t = s.thresholds;
  return {
    version: s.version,
    thresholds: {
      idle_ms: t.idle_ms,
      idle_article_ms: t.idle_article_ms,
      wpm: t.wpm,
      read_time_frac: t.read_time_frac,
      read_scroll_pct: t.read_scroll_pct,
      partial_time_frac: t.partial_time_frac,
      partial_scroll_pct: t.partial_scroll_pct,
      seen_visible_frac: t.seen_visible_frac,
      seen_after_ms: t.seen_after_ms,
      visit_close_ms: t.visit_close_ms,
    },
    exclusions: s.exclusions,
    text_policy: s.text_policy,
    caps: s.caps,
    tombstones: await listTombstones(db),
  };
}

export async function deviceSettingsResponse(
  db: D1Database,
  ifNoneMatch: string | null,
  release?: { latest?: string; url?: string }
): Promise<Response> {
  const s: Record<string, unknown> = { ...(await deviceSettings(db)) };
  if (release?.latest && /^\d+\.\d+\.\d+$/.test(release.latest)) {
    s.client_updates = { extension: { latest: release.latest, ...(release.url ? { url: release.url } : {}) } };
  }
  const body = JSON.stringify(s);
  const etag = `"${(await sha256Hex(body)).slice(0, 32)}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  if (ifNoneMatch && ifNoneMatch.split(',').map((s) => s.trim().replace(/^W\//, '')).includes(etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
}
