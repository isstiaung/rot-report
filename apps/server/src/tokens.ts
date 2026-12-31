import type { Env } from './env';
import { sha256Hex as sha256 } from './util';

/** Machine tokens can only send data (D-14). Reading is only through OAuth sign-in. */
export type MachineScope = 'ingest';
export const TOKEN_PREFIX = 'idt_';

export interface MachineToken {
  id: string;
  name: string;
  scope: MachineScope;
}

const PAIR_TTL_MS = 10 * 60 * 1000;
const PAIR_WINDOW_MS = 10 * 60 * 1000;
const PAIR_MAX_FAILS_PER_IP = 5;
const PAIR_MAX_FAILS_GLOBAL = 20;
// Crockford base32 without I, L, O, U: easy to type on a phone.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';


function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomCode(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => CODE_ALPHABET[b % 32]).join('');
}

/** Creates a machine token. The plaintext is returned once and only its hash is stored. */
export async function createMachineToken(env: Env, name: string, scope: MachineScope) {
  const id = crypto.randomUUID();
  const token = TOKEN_PREFIX + base64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare(
    'INSERT INTO machine_token (id, name, scope, token_hash, created_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, name, scope, await sha256(token), Date.now())
    .run();
  return { id, name, scope, token };
}

export async function lookupMachineToken(env: Env, token: string): Promise<MachineToken | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const row = await env.DB.prepare(
    'SELECT id, name, scope, last_used_at FROM machine_token WHERE token_hash = ? AND revoked_at IS NULL'
  )
    .bind(await sha256(token))
    .first<MachineToken & { last_used_at: number | null }>();
  if (!row) return null;
  // Coarse last-used (1 minute) keeps writes down on busy devices.
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 60_000) {
    await env.DB.prepare('UPDATE machine_token SET last_used_at = ? WHERE id = ?').bind(now, row.id).run();
  }
  return { id: row.id, name: row.name, scope: row.scope };
}

export async function bearerMachineToken(env: Env, request: Request): Promise<MachineToken | null> {
  const auth = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  return match?.[1] ? lookupMachineToken(env, match[1]) : null;
}

export interface TokenRow {
  id: string;
  name: string;
  reported_name: string | null;
  scope: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export async function listMachineTokens(env: Env): Promise<TokenRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT id, name, reported_name, scope, created_at, last_used_at, revoked_at FROM machine_token ORDER BY created_at DESC'
  ).all<TokenRow>();
  return results;
}

export async function revokeMachineToken(env: Env, id: string): Promise<boolean> {
  const r = await env.DB.prepare('UPDATE machine_token SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(Date.now(), id)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Dashboard side: a one-time pairing code for a new device (PRD §12). */
export async function createPairingCode(env: Env, deviceName: string) {
  const code = randomCode(10);
  await env.DB.prepare('INSERT INTO pairing_code (code_hash, device_name, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(code), deviceName, Date.now() + PAIR_TTL_MS)
    .run();
  return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresInSeconds: PAIR_TTL_MS / 1000 };
}

export type PairResult =
  | { ok: true; token: string; tokenId: string; deviceName: string }
  | { ok: false; status: 400 | 429; error: string };

/** Device side: exchange a pairing code for an ingest token. Single use, 10 minutes, rate limited. */
export async function redeemPairingCode(env: Env, rawCode: string, ip: string, reportedName?: string | null): Promise<PairResult> {
  const now = Date.now();
  const since = now - PAIR_WINDOW_MS;
  const fails = await env.DB.prepare(
    'SELECT SUM(ip = ?) AS mine, COUNT(*) AS total FROM pair_attempt WHERE at > ?'
  )
    .bind(ip, since)
    .first<{ mine: number | null; total: number }>();
  if ((fails?.mine ?? 0) >= PAIR_MAX_FAILS_PER_IP) return { ok: false, status: 429, error: 'too_many_attempts' };

  // Crockford base32 reading: O is 0, I and L are 1 (the alphabet has none of them), so a typed code still works.
  const code = rawCode.slice(0, 64).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
  const row = await env.DB.prepare(
    'SELECT code_hash, device_name FROM pairing_code WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?'
  )
    .bind(await sha256(code), now)
    .first<{ code_hash: string; device_name: string }>();
  // The global cap limits guessing; it never locks out someone holding a valid code.
  if (!row && (fails?.total ?? 0) >= PAIR_MAX_FAILS_GLOBAL) return { ok: false, status: 429, error: 'too_many_attempts' };
  if (!row) {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO pair_attempt (ip, at) VALUES (?, ?)').bind(ip, now),
      env.DB.prepare('DELETE FROM pair_attempt WHERE at < ?').bind(now - 24 * 3600_000),
    ]);
    return { ok: false, status: 400, error: 'invalid_or_expired_code' };
  }
  // Single use: only the request that flips used_at gets the token.
  const claim = await env.DB.prepare('UPDATE pairing_code SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
    .bind(now, row.code_hash)
    .run();
  if ((claim.meta.changes ?? 0) === 0) return { ok: false, status: 400, error: 'invalid_or_expired_code' };

  const t = await createMachineToken(env, row.device_name, 'ingest');
  const reported = reportedName?.trim().slice(0, 80);
  if (reported) await env.DB.prepare('UPDATE machine_token SET reported_name = ? WHERE id = ?').bind(reported, t.id).run();
  return { ok: true, token: t.token, tokenId: t.id, deviceName: row.device_name };
}

/** Per-token daily quotas (PRD §11.2). Returns false when this request would go over. */
export async function consumeQuota(
  env: Env,
  tokenId: string,
  records: number,
  bytes: number,
  limits: { records_per_day: number; bytes_per_day: number }
): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const row = await env.DB.prepare('SELECT records, bytes FROM token_usage WHERE token_id = ? AND day = ?')
    .bind(tokenId, day)
    .first<{ records: number; bytes: number }>();
  if ((row?.records ?? 0) + records > limits.records_per_day || (row?.bytes ?? 0) + bytes > limits.bytes_per_day) return false;
  await env.DB.prepare(
    `INSERT INTO token_usage (token_id, day, records, bytes) VALUES (?, ?, ?, ?)
     ON CONFLICT(token_id, day) DO UPDATE SET records = records + excluded.records, bytes = bytes + excluded.bytes`
  )
    .bind(tokenId, day, records, bytes)
    .run();
  return true;
}
