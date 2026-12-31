import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBackup, sqlLiteral } from '../src/backup';
import { ingestRecords } from '../src/ingest';
import { ftsQuery } from '../src/queries';
import { saveSettings } from '../src/settings';
import { type TestEnv, item, makeEnv, span, visit } from './helpers';

const DATA_TABLES = ['visit', 'item', 'focus_span', 'settings', 'deletion', 'machine_token', 'label'];

async function counts(db: D1Database): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of DATA_TABLES) out[t] = (await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())!.n;
  return out;
}

describe('weekly backup to R2', () => {
  let src: TestEnv;
  let dst: TestEnv;
  beforeAll(async () => {
    src = await makeEnv();
    dst = await makeEnv();
  });
  afterAll(async () => {
    await src.dispose();
    await dst.dispose();
  });

  it('quotes SQL literals safely', () => {
    expect(sqlLiteral(null)).toBe('NULL');
    expect(sqlLiteral(42)).toBe('42');
    expect(sqlLiteral("it's")).toBe("'it''s'");
    expect(sqlLiteral([1, 255])).toBe("X'01ff'");
    expect(sqlLiteral('a\nb')).toBe("'a' || char(10) || 'b'");
  });

  it('restores into an empty database with identical rows and working page search; the first lines held for "Was it worth it?" stay out', async () => {
    const now = Date.UTC(2026, 11, 16, 12);
    await saveSettings(src.env.DB, { home_tz: 'Asia/Kolkata' });
    const recs = [
      visit({ id: 'VB1', title: "O'Reilly on compilers", excerpt: 'Ünïcode — and "quotes"\nsecond line' }),
      visit({ id: 'VB2', domain: 'news.ycombinator.com', url: 'https://news.ycombinator.com/' }),
      item({ id: 'IB1', author: 'quillfern' }),
      span({ id: 'SB1' }),
    ];
    expect((await ingestRecords(src.env, recs, { tokenId: null, now })).rejected).toEqual([]);
    await src.env.DB.prepare("INSERT INTO deletion (target_type, target, at) VALUES ('domain', 'old.example', ?)").bind(now).run();

    // A server updated to this code before its tables were updated still has the old first-line table: it stays out.
    await src.env.DB.prepare('CREATE TABLE worth_hint (target TEXT PRIMARY KEY, line TEXT NOT NULL)').run();
    await src.env.DB.prepare("INSERT INTO worth_hint VALUES ('x:1', 'FIRST-LINE-OF-A-POST')").run();

    const r = await runBackup(src.env, now);
    expect(r.status).toBe('ok');
    expect(r.key).toBe('weekly/rotreport-2026-12-16.sql.gz');
    const obj = await src.env.BACKUPS!.get(r.key!);
    const sql = await new Response(obj!.body.pipeThrough(new DecompressionStream('gzip'))).text();
    expect(sql).toContain('INSERT INTO "visit"');
    expect(sql).toContain('INSERT INTO "item"');
    expect(sql).not.toMatch(/INSERT INTO "visit_fts/);
    expect(sql).not.toMatch(/worth_hint|FIRST-LINE-OF-A-POST/);
    expect(sql.split('\n').find((l) => l.startsWith('INSERT INTO "item"'))).not.toMatch(/"text"|"saved_at"|"unsaved_at"|"url"/);

    // Restore: dst already has the migrations applied (makeEnv) and is empty.
    // Every statement is one line, so any splitter works (wrangler's included).
    for (const line of sql.split('\n')) if (line.trim() && !line.startsWith('--')) await dst.env.DB.prepare(line).run();
    expect(await counts(dst.env.DB)).toEqual(await counts(src.env.DB));
    for (const q of ['SELECT * FROM visit ORDER BY rid', 'SELECT * FROM item ORDER BY rid', 'SELECT * FROM settings', 'SELECT * FROM deletion']) {
      expect((await dst.env.DB.prepare(q).all()).results).toEqual((await src.env.DB.prepare(q).all()).results);
    }
    // The page search index is rebuilt by the triggers during restore.
    const hits = await dst.env.DB.prepare('SELECT rowid FROM visit_fts WHERE visit_fts MATCH ?').bind(ftsQuery('compilers')).all();
    expect(hits.results.length).toBe(1);
  });

  it('uploads a large backup in parts and it still restores byte-for-byte', async () => {
    // ~20 MB of hex (incompressible enough to exceed one 8 MiB part after gzip).
    for (const e of [src, dst]) await e.env.DB.prepare('CREATE TABLE bulk (id INTEGER PRIMARY KEY, x TEXT)').run();
    for (let i = 0; i < 40; i++) {
      await src.env.DB.prepare('INSERT INTO bulk (x) SELECT hex(randomblob(2500)) FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 100) SELECT n FROM c)').run();
    }
    const r = await runBackup(src.env, Date.UTC(2026, 11, 20));
    expect(r.bytes!).toBeGreaterThan(8 * 1024 * 1024);
    const obj = await src.env.BACKUPS!.get(r.key!);
    const sql = await new Response(obj!.body.pipeThrough(new DecompressionStream('gzip'))).text();
    const lines = sql.split('\n').filter((l) => l.startsWith('INSERT INTO "bulk"'));
    expect(lines).toHaveLength(4000);
    await dst.env.DB.prepare('DELETE FROM bulk').run();
    for (let i = 0; i < lines.length; i += 50) await dst.env.DB.batch(lines.slice(i, i + 50).map((l) => dst.env.DB.prepare(l)));
    const sum = (e: TestEnv) => e.env.DB.prepare('SELECT COUNT(*) AS n, SUM(length(x)) AS len, MAX(x) AS mx FROM bulk').first();
    expect(await sum(dst)).toEqual(await sum(src));
    await src.env.DB.prepare('DROP TABLE bulk').run();
  }, 120_000);

  it('keeps the newest 12 backups', async () => {
    for (let i = 0; i < 14; i++) await runBackup(src.env, Date.UTC(2027, 0, 1 + i * 7));
    const keys = (await src.env.BACKUPS!.list({ prefix: 'weekly/' })).objects.map((o) => o.key).sort();
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe('weekly/rotreport-2027-01-15.sql.gz');
  });

  it('does nothing without a bucket', async () => {
    expect(await runBackup({ ...src.env, BACKUPS: undefined })).toEqual({ status: 'not_configured' });
  });
});
