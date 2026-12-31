import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getPlatformProxy } from 'wrangler';
import type { Env } from '../src/env';

const root = fileURLToPath(new URL('..', import.meta.url).href);

/** Splits a migration file into statements (keeps CREATE TRIGGER … END; together). */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  let inTrigger = false;
  for (const raw of sql.split('\n')) {
    const line = raw.replace(/--.*$/, '');
    if (!line.trim()) continue;
    cur.push(line);
    if (/^\s*CREATE\s+TRIGGER/i.test(line)) inTrigger = true;
    const ends = line.trim().endsWith(';');
    if (ends && (!inTrigger || /^\s*END;\s*$/i.test(line))) {
      out.push(cur.join('\n'));
      cur = [];
      inTrigger = false;
    }
  }
  return out;
}

export interface TestEnv {
  env: Env;
  sent: { subject: string; text: string; html: string; to: unknown }[];
  dispose: () => Promise<void>;
}

export async function makeEnv(): Promise<TestEnv> {
  const proxy = await getPlatformProxy<Env>({ configPath: `${root}/wrangler.jsonc`, persist: false, remoteBindings: false, envFiles: [] });
  for (const f of readdirSync(`${root}/migrations`).filter((n) => n.endsWith('.sql')).sort()) {
    for (const stmt of splitSql(readFileSync(`${root}/migrations/${f}`, 'utf8'))) await proxy.env.DB.prepare(stmt).run();
  }
  const sent: TestEnv['sent'] = [];
  const grants = new Map<string, { id: string; clientId: string; userId: string; scope: string[]; createdAt: number }>();
  const env = {
    DB: proxy.env.DB,
    OAUTH_KV: proxy.env.OAUTH_KV,
    BACKUPS: proxy.env.BACKUPS,
    PUBLIC_ORIGIN: 'http://localhost:8787',
    ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    ALLOWED_EMAILS: 'dev@localhost',
    DEV_IDENTITY: 'dev@localhost',
    EMAIL_FROM: 'weekly@example.com',
    EMAIL_TO: 'me@example.com',
    EMAIL: {
      async send(m: { subject: string; text: string; html: string; to: unknown }) {
        sent.push(m);
        return { messageId: `m${sent.length}` };
      },
    },
    OAUTH_PROVIDER: {
      async listUserGrants() {
        return { items: [...grants.values()] };
      },
      async revokeGrant(id: string) {
        grants.delete(id);
      },
      async lookupClient() {
        return null;
      },
    },
  } as unknown as Env;
  return { env, sent, dispose: () => proxy.dispose() };
}

export const ORIGIN = 'http://localhost:8787';

export function req(path: string, init: RequestInit & { token?: string; host?: string } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return new Request(`${init.host ?? ORIGIN}${path}`, { ...init, headers });
}

/** Same-origin JSON call to the dashboard API (dev identity on localhost). */
export function apiReq(path: string, method: string, body?: unknown): Request {
  return req(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { Origin: ORIGIN, 'Content-Type': 'application/json' } });
}

let n = 0;
/** Deterministic ULID-shaped ids. */
export const id = (prefix = 'T') => `01${prefix}${String(++n).padStart(24 - prefix.length, '0')}`;

export const BASE = { schema_version: 1, collector_version: '0.1.0', tz: 'UTC', utc_offset_min: 0 };

export function visit(over: Record<string, unknown> = {}) {
  const started = (over.started_at as number) ?? Date.UTC(2026, 11, 14, 9, 0);
  return {
    ...BASE,
    device_id: 'DEV1',
    type: 'visit',
    id: id('V'),
    source: 'extension',
    url: 'https://example.com/a',
    domain: 'example.com',
    title: 'A page',
    excerpt: '',
    word_count: 0,
    page_type: 'other',
    arrival: 'unknown',
    started_at: started,
    last_heartbeat_at: started + 60_000,
    open_ms: 60_000,
    engaged_ms: 30_000,
    max_scroll_pct: 10,
    read_state: 'n/a',
    blocker_active: false,
    feed_mode: 'normal',
    ...over,
  };
}

export function item(over: Record<string, unknown> = {}) {
  return {
    ...BASE,
    device_id: 'DEV1',
    type: 'item',
    id: id('I'),
    visit_id: 'VISIT0000000000000000000001',
    platform: 'x',
    platform_item_id: '100',
    kind: 'post',
    author: 'alice_test',
    text: 'hello world',
    first_seen_at: Date.UTC(2026, 11, 14, 9, 1),
    dwell_ms: 1000,
    max_visible_pct: 60,
    action: 'none',
    arrival: 'served',
    ...over,
  };
}

export function span(over: Record<string, unknown> = {}) {
  const started = (over.started_at as number) ?? Date.UTC(2026, 11, 14, 9, 0);
  return { ...BASE, device_id: 'DEV1', type: 'focus_span', id: id('S'), started_at: started, ended_at: started + 60_000, kind: 'focused', ...over };
}
