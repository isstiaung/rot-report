/** Remote site definitions (PRD §7.1, spec/api.md, spec/signing.md). Rows are written by the publish script; read-only here. */
import { sha256Hex } from './util';

const NAME = /^[a-z0-9_]{1,40}\.json$/;

export async function serveDefinition(db: D1Database, name: string, ifNoneMatch: string | null): Promise<Response> {
  if (name !== 'manifest.json' && !NAME.test(name)) return json404();
  const row = await db.prepare('SELECT body, sha256 FROM definition WHERE name = ?').bind(name).first<{ body: string; sha256: string | null }>();
  if (!row) return json404();
  const hash = row.sha256 && /^[0-9a-f]{64}$/.test(row.sha256) ? row.sha256 : await sha256Hex(row.body);
  const etag = `"${hash}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
  if (ifNoneMatch && ifNoneMatch.split(',').map((s) => s.trim().replace(/^W\//, '')).includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(row.body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
}

function json404() {
  return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
}

/** Built-in host map for the v1 adapters, used until definitions are published. */
export const DEFAULT_PLATFORM_HOSTS: Record<string, string[]> = {
  x: ['x.com', 'twitter.com', 'mobile.x.com', 'mobile.twitter.com'],
  instagram: ['instagram.com'], // = the site definition id (platform in item records)
  hn: ['news.ycombinator.com'],
};

/** Site id → hosts, from published definitions when present. */
export async function platformHosts(db: D1Database): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = { ...DEFAULT_PLATFORM_HOSTS };
  const { results } = await db.prepare(`SELECT name, body FROM definition WHERE name <> 'manifest.json'`).all<{ name: string; body: string }>();
  for (const r of results) {
    try {
      const def = JSON.parse(r.body) as { id?: unknown; hosts?: unknown };
      if (typeof def.id === 'string' && Array.isArray(def.hosts)) {
        out[def.id] = def.hosts.filter((h): h is string => typeof h === 'string').map((h) => h.toLowerCase().replace(/^www\./, ''));
      }
    } catch {
      /* a broken row is the publish script's problem; keep the defaults */
    }
  }
  return out;
}

export function platformForDomain(hosts: Record<string, string[]>, domain: string): string | null {
  for (const [id, list] of Object.entries(hosts)) {
    if (list.some((h) => domain === h || domain.endsWith(`.${h}`))) return id;
  }
  return null;
}
