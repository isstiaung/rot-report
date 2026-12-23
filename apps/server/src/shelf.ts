/** Managing saved posts: read, opened, collection, note, remove. The save itself lives on `item` (spec/records.md). */
import { hasStandingSave } from './queries';

export interface ShelfChange {
  read?: boolean;
  opened?: true;
  collection?: string | null;
  note?: string | null;
  remove?: true;
}

export const MAX_POSTS = 100;

/** Checks a request body; null when it isn't a change to one or more posts. */
export function parseShelfChange(b: Record<string, unknown>): { posts: { platform: string; id: string }[]; change: ShelfChange } | null {
  if (!Array.isArray(b.posts) || !b.posts.length || b.posts.length > MAX_POSTS) return null;
  const posts: { platform: string; id: string }[] = [];
  for (const p of b.posts as { platform?: unknown; id?: unknown }[]) {
    if (typeof p?.platform !== 'string' || !/^[a-z0-9_]{1,40}$/.test(p.platform) || typeof p.id !== 'string' || !p.id || p.id.length > 200) return null;
    posts.push({ platform: p.platform, id: p.id });
  }
  const change: ShelfChange = {};
  if (typeof b.read === 'boolean') change.read = b.read;
  if (b.opened === true) change.opened = true;
  if (b.remove === true) change.remove = true;
  for (const [k, max] of [['collection', 60], ['note', 2000]] as const) {
    if (!(k in b)) continue;
    if (b[k] !== null && typeof b[k] !== 'string') return null;
    const s = ((b[k] as string | null) ?? '').trim();
    change[k] = (k === 'collection' ? s.replace(/\s+/g, ' ') : s).slice(0, max) || null;
  }
  return Object.keys(change).length ? { posts, change } : null;
}

export async function changeShelf(db: D1Database, posts: { platform: string; id: string }[], c: ShelfChange, now = Date.now()): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  for (const p of posts) {
    if (c.remove) {
      // The same as an Undo in Quiet Feed: later than every save of the post, so an old copy sent again can't bring it back.
      stmts.push(
        db
          .prepare(
            `UPDATE item SET unsaved_at = max(?1, coalesce(saved_at, 0) + 1, coalesce(unsaved_at, 0)), saved_at = NULL, url = NULL,
               action = CASE WHEN action = 'save' THEN 'none' ELSE action END, updated_at = ?1
             WHERE platform = ?2 AND platform_item_id = ?3 AND saved_at IS NOT NULL`
          )
          .bind(now, p.platform, p.id),
        db.prepare('DELETE FROM bookmark WHERE platform = ? AND platform_item_id = ?').bind(p.platform, p.id)
      );
      continue;
    }
    const sets: string[] = [];
    const binds: unknown[] = [];
    const set = (col: string, v: unknown) => (sets.push(`${col} = ?`), binds.push(v));
    if (c.read !== undefined) set('read_at', c.read ? now : null);
    if (c.opened) set('opened_at', now);
    if (c.collection !== undefined) set('collection', c.collection);
    if (c.note !== undefined) set('note', c.note);
    stmts.push(
      // Only for a post whose save still stands: never a row about something not recorded, forgotten, or taken back.
      db
        .prepare(
          `INSERT OR IGNORE INTO bookmark (platform, platform_item_id, updated_at)
           SELECT ?1, ?2, ?3 WHERE ${hasStandingSave('?1', '?2')}`
        )
        .bind(p.platform, p.id, now),
      db.prepare(`UPDATE bookmark SET ${sets.join(', ')}, updated_at = ? WHERE platform = ? AND platform_item_id = ?`).bind(...binds, now, p.platform, p.id)
    );
  }
  await db.batch(stmts);
}

/** What you did with a post goes when its save does: rows for posts with no save still standing. */
export const DROP_ORPHAN_SHELF_ROWS = `DELETE FROM bookmark WHERE NOT ${hasStandingSave('bookmark.platform', 'bookmark.platform_item_id')}`;

/** The weekly email named these saved posts: it won't name them again. */
export async function markMentioned(db: D1Database, posts: { platform: string; id: string }[], now = Date.now()): Promise<void> {
  if (!posts.length) return;
  await db.batch(
    posts.map((p) =>
      db
        .prepare(
          `INSERT INTO bookmark (platform, platform_item_id, mentioned_at, updated_at)
           SELECT ?1, ?2, ?3, ?3 WHERE ${hasStandingSave('?1', '?2')}
           ON CONFLICT(platform, platform_item_id) DO UPDATE SET mentioned_at = excluded.mentioned_at`
        )
        .bind(p.platform, p.id, now)
    )
  );
}
