/** Full export (PRD §13): JSON (everything) and CSV (one table per file). Streamed in pages so memory stays flat. */
import { loadSettings } from './settings';

const PAGE = 1000;

interface TableSpec {
  name: string;
  sql: string;
  key: string;
}

const TABLES: Record<string, TableSpec> = {
  visits: { name: 'visits', key: 'rid', sql: `SELECT * FROM visit WHERE rid > ? ORDER BY rid LIMIT ${PAGE}` },
  items: { name: 'items', key: 'rid', sql: `SELECT * FROM item WHERE rid > ? ORDER BY rid LIMIT ${PAGE}` },
  focus_spans: { name: 'focus_spans', key: 'rowid', sql: `SELECT rowid, * FROM focus_span WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  labels: { name: 'labels', key: 'rowid', sql: `SELECT rowid, * FROM label WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  worth: { name: 'worth', key: 'rowid', sql: `SELECT rowid, * FROM worth WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  bookmarks: { name: 'bookmarks', key: 'rowid', sql: `SELECT rowid, * FROM bookmark WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  experiments: { name: 'experiments', key: 'rowid', sql: `SELECT rowid, * FROM experiment WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  deletions: { name: 'deletions', key: 'id', sql: `SELECT * FROM deletion WHERE id > ? ORDER BY id LIMIT ${PAGE}` },
  weekly_summaries: { name: 'weekly_summaries', key: 'rowid', sql: `SELECT rowid, week_start, computed_at, complete, panels, narrative, question, narrative_model, narrative_note, email_sent_at FROM weekly_summary WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  aggregate_daily: { name: 'aggregate_daily', key: 'rowid', sql: `SELECT rowid, * FROM aggregate_daily WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}` },
  ai_usage: { name: 'ai_usage', key: 'id', sql: `SELECT * FROM ai_usage WHERE id > ? ORDER BY id LIMIT ${PAGE}` },
};

async function* rows(db: D1Database, t: TableSpec): AsyncGenerator<Record<string, unknown>> {
  let last = -1;
  for (;;) {
    const { results } = await db.prepare(t.sql).bind(last).all<Record<string, unknown>>();
    for (const r of results) {
      const { rowid: _rowid, ...rest } = r;
      yield t.key === 'rowid' ? rest : r;
    }
    if (results.length < PAGE) return;
    last = Number(results[results.length - 1]![t.key]);
  }
}

function streamOf(produce: (write: (s: string) => Promise<void>) => Promise<void>): ReadableStream {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  (async () => {
    try {
      await produce((s) => writer.write(enc.encode(s)));
      await writer.close();
    } catch (e) {
      await writer.abort(e);
    }
  })();
  return readable;
}

export async function exportJson(db: D1Database, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
  const settings = await loadSettings(db);
  const stamp = new Date().toISOString();
  const body = streamOf(async (write) => {
    await write(`{"format":"rotreport-export","version":1,"exported_at":${JSON.stringify(stamp)},"settings":${JSON.stringify(settings)}`);
    for (const t of Object.values(TABLES)) {
      await write(`,${JSON.stringify(t.name)}:[`);
      let first = true;
      for await (const r of rows(db, t)) {
        await write((first ? '' : ',') + JSON.stringify(r));
        first = false;
      }
      await write(']');
    }
    await write('}\n');
  });
  void ctx;
  return new Response(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="rotreport-export-${stamp.slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formulas, then quote. Only text can be one: a negative number (a time-zone offset west of UTC) stays a number.
  const safe = typeof v !== 'number' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) || safe !== s ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function exportCsv(db: D1Database, table: string): Promise<Response> {
  const t = TABLES[table];
  if (!t) return new Response(JSON.stringify({ error: 'unknown_table', description: `one of ${Object.keys(TABLES).join(', ')}` }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  const stamp = new Date().toISOString().slice(0, 10);
  const body = streamOf(async (write) => {
    let header: string[] | null = null;
    for await (const r of rows(db, t)) {
      if (!header) {
        header = Object.keys(r);
        await write(header.map(csvCell).join(',') + '\r\n');
      }
      await write(header.map((k) => csvCell(r[k])).join(',') + '\r\n');
    }
    if (!header) await write('');
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="rotreport-${t.name}-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

export const EXPORT_TABLES = Object.keys(TABLES);
