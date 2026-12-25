/** "Forget" (PRD §11.6): cascade to items, spans, labels, aggregates, summaries and FTS, then write a tombstone. */
import { PLATFORM_HOSTS } from './settings';
import { DROP_ORPHAN_SHELF_ROWS } from './shelf';
import { addDays, isDay, mondayOf } from './time';

export type ForgetType = 'visit' | 'domain' | 'account' | 'day' | 'all';

export function normalizeForget(target_type: unknown, target: unknown): { target_type: ForgetType; target: string } | null {
  const t = typeof target === 'string' ? target.trim() : '';
  switch (target_type) {
    case 'visit':
      return /^[0-9A-Za-z_-]{1,64}$/.test(t) ? { target_type, target: t } : null;
    case 'domain': {
      const d = t.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
      return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? { target_type, target: d } : null;
    }
    case 'account': {
      const m = /^([a-z0-9_]{1,40}):@?(.{1,200})$/.exec(t);
      return m ? { target_type, target: `${m[1]}:${m[2]}` } : null;
    }
    case 'day':
      return isDay(t) ? { target_type, target: t } : null;
    case 'all':
      return { target_type, target: '*' };
    default:
      return null;
  }
}

interface Conds {
  visit: [string, unknown[]] | null;
  item: [string, unknown[]];
  span: [string, unknown[]] | null;
}

function conditions(type: ForgetType, target: string): Conds {
  switch (type) {
    case 'visit':
      return { visit: ['id = ?', [target]], item: ['visit_id = ?', [target]], span: ['visit_id = ?', [target]] };
    case 'domain': {
      const v = 'domain = ? OR domain LIKE ?';
      const b = [target, `%.${target}`];
      // Items whose visit never arrived are matched by their platform's host.
      const host = `CASE platform ${Object.entries(PLATFORM_HOSTS).map(([p, h]) => `WHEN '${p}' THEN '${h}'`).join(' ')} END`;
      return {
        visit: [`(${v})`, b],
        item: [
          `(visit_id IN (SELECT id FROM visit WHERE ${v}) OR (visit_id NOT IN (SELECT id FROM visit) AND (${host} = ? OR ${host} LIKE ?)))`,
          [...b, ...b],
        ],
        span: [`visit_id IN (SELECT id FROM visit WHERE ${v})`, b],
      };
    }
    case 'day':
      return {
        visit: ['local_day = ?', [target]],
        item: ['(local_day = ? OR visit_id IN (SELECT id FROM visit WHERE local_day = ?))', [target, target]],
        span: ['(local_day = ? OR visit_id IN (SELECT id FROM visit WHERE local_day = ?))', [target, target]],
      };
    case 'account':
      return { visit: null, item: [`lower(platform || ':' || author) = lower(?)`, [target]], span: null };
    case 'all':
      return { visit: ['1 = 1', []], item: ['1 = 1', []], span: ['1 = 1', []] };
  }
}

export interface ForgetResult {
  target_type: ForgetType;
  target: string;
  visits: number;
  items: number;
  spans: number;
  at: number;
}

export async function forget(db: D1Database, type: ForgetType, target: string, now = Date.now()): Promise<ForgetResult> {
  const c = conditions(type, target);
  const q = (sql: string, binds: unknown[]) => db.prepare(sql).bind(...binds);

  // Affected days → weeks whose stored summaries must go (they may describe the forgotten data).
  const dayQueries: D1PreparedStatement[] = [q(`SELECT DISTINCT local_day AS d FROM item WHERE ${c.item[0]}`, c.item[1])];
  if (c.visit) dayQueries.push(q(`SELECT DISTINCT local_day AS d FROM visit WHERE ${c.visit[0]}`, c.visit[1]));
  if (c.span) dayQueries.push(q(`SELECT DISTINCT local_day AS d FROM focus_span WHERE ${c.span[0]}`, c.span[1]));
  const dayResults = await db.batch<{ d: string }>(dayQueries);
  const days = [...new Set(dayResults.flatMap((r) => r.results.map((x) => x.d)))];
  // Record days are in the record's zone; the neighbouring days cover a home-zone week boundary.
  const weeks = [...new Set(days.flatMap((d) => [mondayOf(addDays(d, -1)), mondayOf(d), mondayOf(addDays(d, 1))]))];

  const counts = await db.batch<{ n: number }>([
    c.visit ? q(`SELECT count(*) AS n FROM visit WHERE ${c.visit[0]}`, c.visit[1]) : db.prepare('SELECT 0 AS n'),
    q(`SELECT count(*) AS n FROM item WHERE ${c.item[0]}`, c.item[1]),
    c.span ? q(`SELECT count(*) AS n FROM focus_span WHERE ${c.span[0]}`, c.span[1]) : db.prepare('SELECT 0 AS n'),
  ]);

  const stmts: D1PreparedStatement[] = [];
  if (type === 'all') {
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO forgotten_visit (id, at) SELECT id, ? FROM visit').bind(now),
      db.prepare('DELETE FROM item'),
      db.prepare('DELETE FROM focus_span'),
      db.prepare('DELETE FROM visit'),
      db.prepare('DELETE FROM label'),
      db.prepare('DELETE FROM worth'),
      db.prepare('DELETE FROM bookmark'),
      db.prepare('DELETE FROM experiment'),
      db.prepare('DELETE FROM ai_request'),
      db.prepare('DELETE FROM aggregate_daily'),
      db.prepare('DELETE FROM weekly_summary'),
      db.prepare('DELETE FROM canary_daily'),
      db.prepare('DELETE FROM device'),
      db.prepare(`INSERT INTO visit_fts (visit_fts) VALUES ('rebuild')`),
      db.prepare(`INSERT INTO item_fts (item_fts) VALUES ('rebuild')`)
    );
  } else {
    if (c.visit) stmts.push(q(`INSERT OR IGNORE INTO forgotten_visit (id, at) SELECT id, ? FROM visit WHERE ${c.visit[0]}`, [now, ...c.visit[1]]));
    // Item labels whose item disappears everywhere.
    stmts.push(
      q(
        `DELETE FROM label WHERE target_type = 'item' AND target IN (SELECT platform || ':' || platform_item_id FROM item WHERE ${c.item[0]})
         AND target NOT IN (SELECT platform || ':' || platform_item_id FROM item WHERE NOT (${c.item[0]}))`,
        [...c.item[1], ...c.item[1]]
      )
    );
    // The record of asking the AI about those posts names them too.
    stmts.push(
      q(
        `DELETE FROM ai_request WHERE target_type = 'item' AND target IN (SELECT platform || ':' || platform_item_id FROM item WHERE ${c.item[0]})
         AND target NOT IN (SELECT platform || ':' || platform_item_id FROM item WHERE NOT (${c.item[0]}))`,
        [...c.item[1], ...c.item[1]]
      )
    );
    // Your answers about posts that disappear everywhere.
    stmts.push(
      q(
        `DELETE FROM worth WHERE target_type = 'item' AND target IN (SELECT platform || ':' || platform_item_id FROM item WHERE ${c.item[0]})
         AND target NOT IN (SELECT platform || ':' || platform_item_id FROM item WHERE NOT (${c.item[0]}))`,
        [...c.item[1], ...c.item[1]]
      )
    );
    // A save that was taken back stays taken back: when the row that holds the undo goes, the post's other rows keep it,
    // so forgetting a visit or a day never brings an old save back.
    const samePost = 'u.platform = item.platform AND u.platform_item_id = item.platform_item_id';
    stmts.push(
      q(
        `UPDATE item SET unsaved_at = max(coalesce(unsaved_at, -1), (SELECT max(u.unsaved_at) FROM item u WHERE ${samePost} AND (${c.item[0]})))
         WHERE coalesce((${c.item[0]}), 0) = 0 AND EXISTS (SELECT 1 FROM item u WHERE ${samePost} AND u.unsaved_at IS NOT NULL AND (${c.item[0]}))`,
        [...c.item[1], ...c.item[1], ...c.item[1]]
      )
    );
    if (c.visit) {
      stmts.push(
        q(
          `DELETE FROM worth WHERE target_type = 'url' AND target IN (SELECT url FROM visit WHERE ${c.visit[0]})
           AND target NOT IN (SELECT url FROM visit WHERE NOT (${c.visit[0]}))`,
          [...c.visit[1], ...c.visit[1]]
        )
      );
      // URL labels whose URL has no remaining visit.
      stmts.push(
        q(
          `DELETE FROM label WHERE target_type = 'url' AND target IN (SELECT url FROM visit WHERE ${c.visit[0]})
           AND target NOT IN (SELECT url FROM visit WHERE NOT (${c.visit[0]}))`,
          [...c.visit[1], ...c.visit[1]]
        )
      );
      stmts.push(
        q(
          `DELETE FROM ai_request WHERE target_type = 'url' AND target NOT IN (SELECT url FROM visit WHERE NOT (${c.visit[0]}))
           AND target IN (SELECT url FROM visit WHERE ${c.visit[0]})`,
          [...c.visit[1], ...c.visit[1]]
        )
      );
    }
    stmts.push(q(`DELETE FROM item WHERE ${c.item[0]}`, c.item[1]));
    // Read state, notes and collections of posts with no save left.
    stmts.push(db.prepare(DROP_ORPHAN_SHELF_ROWS));
    if (c.span) stmts.push(q(`DELETE FROM focus_span WHERE ${c.span[0]}`, c.span[1]));
    if (c.visit) stmts.push(q(`DELETE FROM visit WHERE ${c.visit[0]}`, c.visit[1]));
    if (type === 'domain') stmts.push(q(`UPDATE experiment SET site = NULL WHERE site = ? OR site LIKE ?`, [target, `%.${target}`]));
    if (type === 'domain') stmts.push(q(`DELETE FROM label WHERE target_type = 'domain' AND (target = ? OR target LIKE ?)`, [target, `%.${target}`]));
    if (type === 'account') stmts.push(q(`DELETE FROM label WHERE target_type = 'account' AND target = ?`, [target]));
    if (type === 'domain') stmts.push(q(`DELETE FROM ai_request WHERE target_type = 'domain' AND (target = ? OR target LIKE ?)`, [target, `%.${target}`]));
    if (type === 'account') stmts.push(q(`DELETE FROM ai_request WHERE target_type = 'account' AND target = ?`, [target]));
    for (const d of days) stmts.push(q('DELETE FROM aggregate_daily WHERE day = ?', [d]));
    for (const w of weeks) stmts.push(q('DELETE FROM weekly_summary WHERE week_start = ?', [w]));
  }
  stmts.push(q('INSERT INTO deletion (target_type, target, at) VALUES (?, ?, ?)', [type, target, now]));
  await db.batch(stmts);
  return {
    target_type: type,
    target,
    visits: counts[0]?.results[0]?.n ?? 0,
    items: counts[1]?.results[0]?.n ?? 0,
    spans: counts[2]?.results[0]?.n ?? 0,
    at: now,
  };
}
