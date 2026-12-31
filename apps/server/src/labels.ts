import type { Settings } from './settings';
import { CATEGORIES, TOPIC_NAME_MAX, isUserExcluded, itemDomainSql, itemSendable, loadSettings, saveSettings, textPolicyFor } from './settings';
import { batchAll, chunk, placeholders } from './util';

export type Origin = 'user' | 'rule' | 'list' | 'ai';
export type TargetType = 'domain' | 'account' | 'url' | 'item';
const RANK: Record<Origin, number> = { user: 4, rule: 3, list: 2, ai: 1 };

export interface LabelFields {
  category?: string | null;
  topics?: string[] | null;
  tone?: string | null;
  quality?: number | null;
  valued?: boolean | null;
}

export interface LabelRow {
  target_type: TargetType;
  target: string;
  category: string | null;
  category_origin: Origin | null;
  topics: string | null;
  topics_origin: Origin | null;
  tone: string | null;
  tone_origin: Origin | null;
  quality: number | null;
  quality_origin: Origin | null;
  valued: number | null;
  valued_origin: Origin | null;
  state: 'pending' | 'done' | 'failed' | 'skipped';
  state_reason: string | null;
  ai_attempts: number;
  updated_at: number;
}

const FIELDS = ['category', 'topics', 'tone', 'quality', 'valued'] as const;

export function emptyLabel(target_type: TargetType, target: string, now: number): LabelRow {
  return {
    target_type, target, category: null, category_origin: null, topics: null, topics_origin: null, tone: null,
    tone_origin: null, quality: null, quality_origin: null, valued: null, valued_origin: null, state: 'done',
    state_reason: null, ai_attempts: 0, updated_at: now,
  };
}

/**
 * Per-field precedence (PRD §5): user > rule > list > ai. A write replaces a field only when its origin ranks at least
 * as high as the field's current origin. `null` from the user clears that field (and its origin).
 */
export function mergeLabel(existing: LabelRow, fields: LabelFields, origin: Origin, now: number): LabelRow {
  const next = { ...existing, updated_at: now };
  for (const f of FIELDS) {
    if (!(f in fields)) continue;
    const value = fields[f];
    const curOrigin = next[`${f}_origin`] as Origin | null;
    if (value === undefined) continue;
    if (value === null || (Array.isArray(value) && value.length === 0)) {
      // Only the same or a stronger layer may clear a value.
      if (origin === 'user' && (!curOrigin || RANK[origin] >= RANK[curOrigin])) {
        (next as Record<string, unknown>)[f] = null;
        (next as Record<string, unknown>)[`${f}_origin`] = null;
      }
      continue;
    }
    if (curOrigin && RANK[origin] < RANK[curOrigin]) continue;
    const stored = f === 'topics' ? JSON.stringify(value) : f === 'valued' ? (value ? 1 : 0) : value;
    (next as Record<string, unknown>)[f] = stored;
    (next as Record<string, unknown>)[`${f}_origin`] = origin;
  }
  return next;
}

export async function getLabels(db: D1Database, target_type: TargetType, targets: string[]): Promise<Map<string, LabelRow>> {
  const out = new Map<string, LabelRow>();
  for (const part of chunk([...new Set(targets)], 90)) {
    const { results } = await db
      .prepare(`SELECT * FROM label WHERE target_type = ? AND target IN (${placeholders(part.length)})`)
      .bind(target_type, ...part)
      .all<LabelRow>();
    for (const r of results) out.set(r.target, r);
  }
  return out;
}

const UPSERT = `INSERT INTO label (target_type, target, category, category_origin, topics, topics_origin, tone, tone_origin,
  quality, quality_origin, valued, valued_origin, state, state_reason, ai_attempts, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(target_type, target) DO UPDATE SET category = excluded.category, category_origin = excluded.category_origin,
  topics = excluded.topics, topics_origin = excluded.topics_origin, tone = excluded.tone, tone_origin = excluded.tone_origin,
  quality = excluded.quality, quality_origin = excluded.quality_origin, valued = excluded.valued,
  valued_origin = excluded.valued_origin, state = excluded.state, state_reason = excluded.state_reason,
  ai_attempts = excluded.ai_attempts, updated_at = excluded.updated_at`;

/**
 * The same write, made only if the post or page it is about is still recorded. A sorter's answer can arrive many
 * seconds after it was asked for; if the owner forgot that post or page meanwhile, nothing about it comes back.
 */
const UPSERT_IF_RECORDED = UPSERT.replace(
  'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  `SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16
   WHERE CASE ?1
     WHEN 'item' THEN EXISTS (SELECT 1 FROM item WHERE platform = substr(?2, 1, instr(?2, ':') - 1) AND platform_item_id = substr(?2, instr(?2, ':') + 1))
     WHEN 'url' THEN EXISTS (SELECT 1 FROM visit WHERE url = ?2)
     ELSE 1 END`
);

export function labelUpsertIfRecorded(db: D1Database, l: LabelRow): D1PreparedStatement {
  return db.prepare(UPSERT_IF_RECORDED).bind(
    l.target_type, l.target, l.category, l.category_origin, l.topics, l.topics_origin, l.tone, l.tone_origin, l.quality,
    l.quality_origin, l.valued, l.valued_origin, l.state, l.state_reason, l.ai_attempts, l.updated_at
  );
}

export function labelUpsert(db: D1Database, l: LabelRow): D1PreparedStatement {
  return db.prepare(UPSERT).bind(
    l.target_type, l.target, l.category, l.category_origin, l.topics, l.topics_origin, l.tone, l.tone_origin, l.quality,
    l.quality_origin, l.valued, l.valued_origin, l.state, l.state_reason, l.ai_attempts, l.updated_at
  );
}

/** Write one layer's values for many targets of one type. */
export async function writeLabels(
  db: D1Database,
  target_type: TargetType,
  entries: { target: string; fields: LabelFields; state?: LabelRow['state']; state_reason?: string | null }[],
  origin: Origin,
  now = Date.now()
): Promise<void> {
  const existing = await getLabels(db, target_type, entries.map((e) => e.target));
  const stmts = entries.map((e) => {
    let row = existing.get(e.target) ?? emptyLabel(target_type, e.target, now);
    row = mergeLabel(row, e.fields, origin, now);
    if (e.state) row.state = e.state;
    if (e.state_reason !== undefined) row.state_reason = e.state_reason;
    return labelUpsert(db, row);
  });
  await batchAll(db, stmts);
}

/** Popup / dashboard tag (spec/api.md POST /tags). */
export async function setUserTag(db: D1Database, target_type: 'domain' | 'account', target: string, valued: boolean | null) {
  await writeLabels(db, target_type, [{ target, fields: { valued } }], 'user');
}

export function normalizeTagTarget(target_type: unknown, target: unknown): { target_type: 'domain' | 'account'; target: string } | null {
  if (typeof target !== 'string' || !target.trim() || target.length > 300) return null;
  const t = target.trim();
  if (target_type === 'domain') {
    const d = t.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
    return /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d) ? { target_type, target: d } : null;
  }
  if (target_type === 'account') {
    const m = /^([a-z0-9_]+):(.+)$/.exec(t);
    return m ? { target_type, target: `${m[1]}:${m[2]!.replace(/^@/, '')}` } : null;
  }
  return null;
}

// ------------------------------------------------------------------------------------------- rules + lists

/** Most specific matching rule (suffix match on the domain). */
export function ruleFor(settings: Settings, domain: string) {
  let best: Settings['rules'][number] | undefined;
  for (const r of settings.rules) {
    if (domain === r.domain || domain.endsWith(`.${r.domain}`)) {
      if (!best || r.domain.length > best.domain.length) best = r;
    }
  }
  return best;
}

/** Layer 1 + 2 for domains: rules (category, topics) and quality lists. Creates or refreshes domain labels. */
export async function applyRulesAndLists(db: D1Database, settings: Settings, domains?: string[], now = Date.now()) {
  let list = domains;
  if (!list) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT domain FROM visit WHERE domain NOT IN (SELECT target FROM label WHERE target_type = 'domain')
         UNION SELECT target AS domain FROM label WHERE target_type = 'domain' AND (category_origin IS NULL OR category_origin IN ('rule', 'list', 'ai'))
         LIMIT 20000`
      )
      .all<{ domain: string }>();
    list = results.map((r) => r.domain);
  }
  if (!list.length) return 0;
  const listRows = new Map<string, number | null>();
  for (const part of chunk(list, 90)) {
    const { results } = await db
      .prepare(`SELECT domain, quality FROM list_entry WHERE domain IN (${placeholders(part.length)})`)
      .bind(...part)
      .all<{ domain: string; quality: number | null }>();
    for (const r of results) listRows.set(r.domain, r.quality);
  }
  const existing = await getLabels(db, 'domain', list);
  const stmts: D1PreparedStatement[] = [];
  for (const domain of list) {
    const before = existing.get(domain) ?? emptyLabel('domain', domain, now);
    let row = before;
    const rule = ruleFor(settings, domain);
    // A removed rule should stop applying: clear rule-origin fields first.
    if (row.category_origin === 'rule') row = { ...row, category: null, category_origin: null };
    if (row.topics_origin === 'rule') row = { ...row, topics: null, topics_origin: null };
    if (rule) row = mergeLabel(row, { category: rule.category, ...(rule.topics?.length ? { topics: rule.topics } : {}) }, 'rule', now);
    const q = listRows.get(domain);
    if (q !== undefined && q !== null) row = mergeLabel(row, { quality: q }, 'list', now);
    const changed = FIELDS.some((f) => row[f] !== before[f] || row[`${f}_origin`] !== before[`${f}_origin`]) || !existing.has(domain);
    if (changed) stmts.push(labelUpsert(db, { ...row, updated_at: now }));
  }
  await batchAll(db, stmts);
  return stmts.length;
}

/** Import a quality list (CSV: domain,quality[,lean]; quality 0..1 or 0..100). */
export async function importList(db: D1Database, csv: string, source: string): Promise<number> {
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const [d, q, lean] = line.split(',').map((s) => s?.trim());
    if (!d || !q || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)) continue;
    let quality = Number(q);
    if (!Number.isFinite(quality)) continue;
    if (quality > 1) quality = quality / 100;
    const leanN = lean !== undefined && lean !== '' && Number.isFinite(Number(lean)) ? Number(lean) : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO list_entry (domain, quality, lean, source, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(domain) DO UPDATE SET quality = excluded.quality, lean = excluded.lean, source = excluded.source, updated_at = excluded.updated_at`
        )
        .bind(d.toLowerCase().replace(/^www\./, ''), Math.max(0, Math.min(1, quality)), leanN, source.slice(0, 80), now)
    );
    if (stmts.length >= 50_000) break;
  }
  await batchAll(db, stmts, 100);
  return stmts.length;
}

// ------------------------------------------------------------------------------------------- AI queue (PRD §8)

export const TONES = ['informative', 'analytical', 'opinion', 'outrage', 'humor', 'personal', 'promotional', 'other'] as const;
export const QUALITY_BANDS = { low: 0.2, mixed: 0.5, high: 0.8 } as const;

export function isCategory(c: unknown): c is string {
  return typeof c === 'string' && (CATEGORIES as readonly string[]).includes(c);
}

// ------------------------------------------------------------------------------------------- renaming a topic

export type TopicRename = { ok: true; changed: number; merged: boolean } | { ok: false; message: string };

/**
 * Renames a topic everywhere it is kept, so posts and pages already sorted into it follow: the topic list, rules,
 * goals, and every label. Renaming to a topic that already exists merges the two. Past weeks are counted again.
 */
export async function renameTopic(db: D1Database, fromRaw: unknown, toRaw: unknown, now = Date.now()): Promise<TopicRename> {
  // The same limit as the settings page puts on a topic's name.
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase().slice(0, TOPIC_NAME_MAX) : '');
  const from = clean(fromRaw);
  const to = clean(toRaw);
  const settings = await loadSettings(db);
  const has = `json_valid(topics) AND EXISTS (SELECT 1 FROM json_each(label.topics) WHERE value = ?1)`;
  const changed = from ? (await db.prepare(`SELECT count(*) AS n FROM label WHERE ${has}`).bind(from).first<{ n: number }>())?.n ?? 0 : 0;
  // A name that is gone from the list but still on some posts is one a rename left half done (or one a post was
  // given while the rename ran): it can be renamed again to finish the job.
  if (!from || (!settings.topics.includes(from) && !changed)) return { ok: false, message: 'That topic is not in your list. Reload the page.' };
  if (!to) return { ok: false, message: 'Type the new name.' };
  if (to === from) return { ok: false, message: 'That is already its name.' };
  const merged = settings.topics.includes(to);
  // Posts and pages first, the list second: if this stops half way the old name is still in the list, so doing it
  // again picks up where it stopped.
  const relabel = () =>
    db
      .prepare(
        `UPDATE label SET updated_at = ?3,
           topics = (SELECT json_group_array(t) FROM (SELECT DISTINCT CASE WHEN value = ?1 THEN ?2 ELSE value END AS t FROM json_each(label.topics)))
         WHERE ${has}`
      )
      .bind(from, to, now);
  await db.batch([
    relabel(),
    // Weeks already counted hold the old name: count them again when they are next opened.
    db.prepare('UPDATE weekly_summary SET computed_at = 0'),
  ]);
  const swap = (list: string[]) => [...new Set(list.map((t) => (t === from ? to : t)))];
  const topics = swap(settings.topics);
  await saveSettings(db, {
    ...settings,
    topics: topics.includes(to) ? topics : [...topics, to],
    rules: settings.rules.map((r) => (r.topics ? { ...r, topics: swap(r.topics) } : r)),
    goals: { ...settings.goals, more_of: swap(settings.goals.more_of), less_of: swap(settings.goals.less_of) },
  });
  // Once more, now that the old name is off the list: a post sorted between the first pass and the change of the list
  // was still allowed the old name.
  await relabel().run();
  return { ok: true, changed, merged };
}
