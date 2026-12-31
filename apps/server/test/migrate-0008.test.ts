// Updating a database that an earlier version filled: what that version stored is deleted, everything else stays.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import type { Env } from '../src/env';
import { splitSql } from './helpers';

const root = fileURLToPath(new URL('..', import.meta.url).href);

describe('migration 0008 on a database with rows in it', () => {
  it('deletes post text, saved posts, X and Instagram page titles and batch records, and keeps the rest', async () => {
    const proxy = await getPlatformProxy<Env>({ configPath: `${root}/wrangler.jsonc`, persist: false, remoteBindings: false, envFiles: [] });
    const db = proxy.env.DB;
    const apply = async (f: string) => {
      for (const stmt of splitSql(readFileSync(`${root}/migrations/${f}`, 'utf8'))) await db.prepare(stmt).run();
    };
    const files = readdirSync(`${root}/migrations`).filter((n) => n.endsWith('.sql')).sort();
    try {
      for (const f of files.filter((n) => n < '0008')) await apply(f);

      const visitRow = (id: string, url: string, domain: string, title: string) =>
        db
          .prepare(
            `INSERT INTO visit (id, device_id, source, url, domain, title, excerpt, word_count, page_type, arrival, started_at, last_heartbeat_at, open_ms, engaged_ms,
               max_scroll_pct, read_state, blocker_active, feed_mode, text_truncated, tz, utc_offset_min, local_day, schema_version, collector_version, received_at, updated_at)
             VALUES (?, 'D1', 'extension', ?, ?, ?, 'OLD-EXCERPT', 0, 'other', 'chosen', 1, 2, 3, 4, 0, 'none', 0, 'none', 0, 'UTC', 0, '2026-12-01', 1, '0.1.14', 5, 5)`
          )
          .bind(id, url, domain, title);
      const N = 400;
      const items = Array.from({ length: N }, (_, i) =>
        db
          .prepare(
            `INSERT INTO item (id, visit_id, platform, platform_item_id, kind, author, text, first_seen_at, dwell_ms, max_visible_pct, action, arrival, text_truncated,
               device_id, tz, utc_offset_min, local_day, collector_version, received_at, updated_at, saved_at, unsaved_at, url)
             VALUES (?, 'V1', 'x', ?, 'post', 'quillfern', ?, 10, 20, 30, 'none', 'served', 0, 'D1', 'UTC', 0, '2026-12-01', '0.1.14', 40, 40, ?, NULL, ?)`
          )
          .bind(`I${i}`, `${1000 + i}`, `OLD-WORDS-OF-A-POST ${i}`, i % 3 ? null : 50, `https://x.com/quillfern/status/${1000 + i}`)
      );
      await db.batch([
        visitRow('V1', 'https://x.com/quillfern/status/1000', 'x.com', 'quillfern on X: "OLD-WORDS-IN-A-TITLE"'),
        visitRow('V2', 'https://www.instagram.com/p/Cabc/', 'www.instagram.com', 'OLD-CAPTION-IN-A-TITLE'),
        visitRow('V3', 'https://news.example/a', 'news.example', 'Rates rise again'),
        ...items,
        db.prepare(`INSERT INTO bookmark (platform, platform_item_id, collection, note, updated_at) VALUES ('x', '1000', 'OLD-COLLECTION', 'OLD-NOTE', 1)`),
        db.prepare(`INSERT INTO ai_batch (anthropic_id, model, status, request_count, submitted_at) VALUES ('b1', 'm', 'submitted', 1, 0)`),
        db.prepare(`INSERT INTO ai_request (batch_id, custom_id, target_type, target) VALUES (1, 'c1', 'item', 'x:1000')`),
        db.prepare(`INSERT INTO label (target_type, target, category, category_origin, state, ai_attempts, ai_request_id, updated_at) VALUES ('item', 'x:1000', 'science', 'ai', 'done', 1, 1, 7)`),
        db.prepare(`INSERT INTO label (target_type, target, state, ai_attempts, ai_request_id, updated_at) VALUES ('item', 'x:1001', 'queued', 0, 1, 7)`),
        db.prepare(`INSERT INTO weekly_summary (week_start, computed_at, complete, panels) VALUES ('2026-11-30', 99, 1, '{}')`),
      ]);
      expect((await db.prepare(`SELECT count(*) AS n FROM item_fts WHERE item_fts MATCH 'WORDS'`).first<{ n: number }>())!.n).toBe(N);

      await apply('0008_sort_on_arrival.sql');

      const dump = async (table: string) => JSON.stringify((await db.prepare(`SELECT * FROM ${table}`).all()).results);
      const everything = (await Promise.all(['item', 'visit', 'label', 'weekly_summary'].map(dump))).join('');
      for (const gone of ['OLD-WORDS', 'OLD-CAPTION', 'OLD-NOTE', 'OLD-COLLECTION', 'quillfern/status']) {
        // The address of a visited page is a visit's own record and stays; nothing else of these does.
        expect(everything.replaceAll('https://x.com/quillfern/status/1000', ''), gone).not.toContain(gone);
      }
      const names = (await db.prepare(`SELECT name FROM sqlite_master`).all<{ name: string }>()).results.map((r) => r.name);
      for (const gone of ['bookmark', 'ai_batch', 'ai_request', 'item_fts', 'item_fts_ai', 'item_fts_ad', 'item_fts_au', 'item_saved']) expect(names).not.toContain(gone);

      // What is kept: every post, with its account, time and attention; pages of ordinary sites, with their titles.
      expect(await db.prepare(`SELECT count(*) AS n, sum(dwell_ms) AS dwell, min(author) AS author, sum(has_text) AS has_text FROM item`).first()).toEqual({ n: N, dwell: 20 * N, author: 'quillfern', has_text: 0 });
      expect((await db.prepare(`SELECT id, title, excerpt FROM visit ORDER BY id`).all()).results).toEqual([
        { id: 'V1', title: '', excerpt: '' },
        { id: 'V2', title: '', excerpt: '' },
        { id: 'V3', title: 'Rates rise again', excerpt: 'OLD-EXCERPT' },
      ]);
      // Page search still works for what is kept, and no longer finds what was blanked.
      const found = async (word: string) => (await db.prepare(`SELECT count(*) AS n FROM visit_fts WHERE visit_fts MATCH ?`).bind(word).first<{ n: number }>())!.n;
      expect(await found('Rates')).toBe(1);
      expect(await found('quillfern')).toBe(0);
      // Sorting already done stays; what was waiting in a batch goes back to waiting.
      expect((await db.prepare(`SELECT target, category, state, state_reason FROM label ORDER BY target`).all()).results).toEqual([
        { target: 'x:1000', category: 'science', state: 'done', state_reason: null },
        { target: 'x:1001', category: null, state: 'pending', state_reason: null },
      ]);
      expect(await db.prepare(`SELECT computed_at FROM weekly_summary`).first()).toEqual({ computed_at: 0 });
    } finally {
      await proxy.dispose();
    }
  }, 60_000);
});
