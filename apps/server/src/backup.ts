/**
 * Weekly backup of the whole database to R2, as gzipped SQL INSERT statements (a logical dump).
 *
 * Restore (apps/server/README.md, "Backups"): create an empty D1, apply migrations, then
 *   gunzip -k rotreport-<date>.sql.gz && npx wrangler d1 execute <db> --remote --file rotreport-<date>.sql
 * The search indexes are not dumped: the insert triggers rebuild them during the restore. OAuth grants live in KV and
 * are not backed up (reconnect Claude after a restore). Data is kept forever (D-12), so every backup is complete; the
 * last KEEP backups are kept.
 */
import type { Env } from './env';

const PREFIX = 'weekly/';
const KEEP = 12;
const PAGE = 500;
/** R2 multipart: every part but the last must be the same size, at least 5 MiB. */
const PART = 8 * 1024 * 1024;

/** Tables that are not data: SQLite/D1 internals and the FTS indexes (rebuilt by triggers on restore). */
function isDataTable(name: string): boolean {
  return !/^(sqlite_|_cf_|d1_)/.test(name) && !/_fts($|_)/.test(name);
}

export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v) || Array.isArray(v)) {
    const bytes = Array.isArray(v) ? Uint8Array.from(v as number[]) : new Uint8Array(v instanceof ArrayBuffer ? v : (v as ArrayBufferView).buffer);
    return `X'${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}'`;
  }
  // One statement per line, whatever the data: line breaks become char(10)/char(13) concatenations.
  return `'${String(v).replace(/'/g, "''").replace(/\r/g, "' || char(13) || '").replace(/\n/g, "' || char(10) || '")}'`;
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Yields the dump in chunks of SQL text. */
export async function* dumpSql(db: D1Database, stamp: string): AsyncGenerator<string> {
  yield `-- Rot Report backup, ${stamp}\n-- Restore into an EMPTY database that has the migrations applied (apps/server/README.md, "Backups").\nPRAGMA defer_foreign_keys = true;\n`;
  const { results: tables } = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all<{ name: string }>();
  for (const { name } of tables) {
    if (!isDataTable(name)) continue;
    let last = -Infinity;
    let count = 0;
    for (;;) {
      const { results } = await db
        .prepare(`SELECT rowid AS __rowid, * FROM ${ident(name)} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`)
        .bind(last === -Infinity ? -9007199254740991 : last)
        .all<Record<string, unknown>>();
      if (!results.length) break;
      let chunk = '';
      for (const r of results) {
        const { __rowid, ...row } = r;
        const cols = Object.keys(row);
        chunk += `INSERT INTO ${ident(name)} (${cols.map(ident).join(', ')}) VALUES (${cols.map((c) => sqlLiteral(row[c])).join(', ')});\n`;
        last = Number(__rowid);
      }
      count += results.length;
      yield chunk;
      if (results.length < PAGE) break;
    }
    yield `-- ${name}: ${count} rows\n`;
  }
}

function gzipStream(source: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const plain = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const { value, done } = await source.next();
      if (done) ctrl.close();
      else ctrl.enqueue(enc.encode(value));
    },
  });
  return plain.pipeThrough(new CompressionStream('gzip'));
}

/** Writes the stream to R2: one put when small, multipart with equal-size parts when large. */
async function putStream(bucket: R2Bucket, key: string, stream: ReadableStream<Uint8Array>, contentType: string): Promise<number> {
  const reader = stream.getReader();
  let buf = new Uint8Array(0);
  let total = 0;
  let upload: R2MultipartUpload | null = null;
  const parts: R2UploadedPart[] = [];
  const append = (a: Uint8Array, b: Uint8Array) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        buf = append(buf, value);
        total += value.length;
      }
      while (buf.length >= PART) {
        upload ??= await bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
        parts.push(await upload.uploadPart(parts.length + 1, buf.slice(0, PART)));
        buf = buf.slice(PART);
      }
      if (done) break;
    }
    if (!upload) {
      await bucket.put(key, buf, { httpMetadata: { contentType } });
    } else {
      if (buf.length) parts.push(await upload.uploadPart(parts.length + 1, buf));
      await upload.complete(parts);
    }
    return total;
  } catch (e) {
    await upload?.abort().catch(() => {});
    throw e;
  }
}

export interface BackupResult {
  status: 'ok' | 'not_configured';
  key?: string;
  bytes?: number;
  deleted?: string[];
}

export async function runBackup(env: Env, now = Date.now()): Promise<BackupResult> {
  if (!env.BACKUPS) return { status: 'not_configured' };
  const stamp = new Date(now).toISOString();
  const key = `${PREFIX}rotreport-${stamp.slice(0, 10)}.sql.gz`;
  const bytes = await putStream(env.BACKUPS, key, gzipStream(dumpSql(env.DB, stamp)), 'application/gzip');
  // Retention: newest KEEP by name (names sort by date).
  const listed = await env.BACKUPS.list({ prefix: PREFIX, limit: 1000 });
  const old = listed.objects.map((o) => o.key).sort().reverse().slice(KEEP);
  if (old.length) await env.BACKUPS.delete(old);
  return { status: 'ok', key, bytes, deleted: old };
}

/**
 * After a Forget: write a fresh backup (the forgotten data is already gone from it), then delete every other backup,
 * so no copy of forgotten data stays in R2. If the fresh backup fails, the old ones are kept and the error surfaces.
 */
export async function replaceBackupsAfterForget(env: Env, now = Date.now()): Promise<BackupResult> {
  if (!env.BACKUPS) return { status: 'not_configured' };
  const before = (await env.BACKUPS.list({ prefix: PREFIX, limit: 1000 })).objects.map((o) => o.key);
  const r = await runBackup(env, now);
  const old = before.filter((k) => k !== r.key);
  if (old.length) await env.BACKUPS.delete(old);
  return { ...r, deleted: [...new Set([...(r.deleted ?? []), ...old])] };
}
