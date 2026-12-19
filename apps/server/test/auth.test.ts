import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { createMachineToken, createPairingCode } from '../src/tokens';
import { ORIGIN, type TestEnv, apiReq, makeEnv, req } from './helpers';

let t: TestEnv;
beforeAll(async () => {
  t = await makeEnv();
});
afterAll(() => t.dispose());

const pair = (code: string, ip: string) =>
  handleRequest(req('/pair', { method: 'POST', body: JSON.stringify({ code }), headers: { 'CF-Connecting-IP': ip } }), t.env);

describe('pairing (PRD §12)', () => {
  it('redeems a code once, case- and dash-insensitively', async () => {
    const { code } = await createPairingCode(t.env, 'Phone');
    const r = await pair(code.toLowerCase().replace('-', ''), '10.0.0.1');
    expect(r.status).toBe(201);
    const body = (await r.json()) as { token: string; device_name: string };
    expect(body.token).toMatch(/^idt_/);
    expect(body.device_name).toBe('Phone');
    expect((await pair(code, '10.0.0.1')).status).toBe(400);
  });

  it('expired codes are refused', async () => {
    const { code } = await createPairingCode(t.env, 'Old');
    await t.env.DB.prepare('UPDATE pairing_code SET expires_at = 1').run();
    const r = await pair(code, '10.0.0.2');
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'invalid_or_expired_code' });
  });

  it('locks an IP after 5 failures; after 20 failures in 10 minutes only wrong codes are refused', async () => {
    await t.env.DB.prepare('DELETE FROM pair_attempt').run();
    for (let i = 0; i < 5; i++) expect((await pair(`WRONG${i}`, '10.1.1.1')).status).toBe(400);
    expect((await pair('WRONGX', '10.1.1.1')).status).toBe(429);
    // A different IP still works until the global limit.
    const { code } = await createPairingCode(t.env, 'Laptop');
    expect((await pair(code, '10.1.1.2')).status).toBe(201);
    for (let i = 0; i < 15; i++) await pair(`BAD${i}`, `10.2.0.${i}`);
    const locked = await pair('GUESS1', '10.9.9.8');
    expect(locked.status).toBe(429);
    expect(await locked.json()).toEqual({ error: 'too_many_attempts' });
    // Junk from others never locks out the person holding a valid code.
    const { code: c2 } = await createPairingCode(t.env, 'Tablet');
    expect((await pair(c2, '10.9.9.9')).status).toBe(201);
    // Failures older than 10 minutes no longer count.
    await t.env.DB.prepare('UPDATE pair_attempt SET at = at - 11 * 60000').run();
    expect((await pair('GUESS2', '10.9.9.8')).status).toBe(400);
  });

  it('pairing again with the current token replaces it; without one nothing else is revoked', async () => {
    await t.env.DB.prepare('DELETE FROM pair_attempt').run();
    const { code } = await createPairingCode(t.env, 'Brave');
    const first = (await (await pair(code, '10.4.4.4')).json()) as { token: string; token_id: string };
    const { code: again } = await createPairingCode(t.env, 'Brave');
    const res = await handleRequest(req('/pair', { method: 'POST', token: first.token, body: JSON.stringify({ code: again }), headers: { 'CF-Connecting-IP': '10.4.4.4' } }), t.env);
    expect(res.status).toBe(201);
    const second = (await res.json()) as { token_id: string };
    const rows = await t.env.DB.prepare('SELECT id, revoked_at FROM machine_token WHERE id IN (?, ?)').bind(first.token_id, second.token_id).all<{ id: string; revoked_at: number | null }>();
    expect(rows.results.find((r) => r.id === first.token_id)?.revoked_at).not.toBeNull();
    expect(rows.results.find((r) => r.id === second.token_id)?.revoked_at).toBeNull();
  });

  it('reads a typed code the Crockford way: O is 0, I and L are 1, case and dashes ignored', async () => {
    await t.env.DB.prepare('DELETE FROM pair_attempt').run();
    let code = '';
    for (let i = 0; i < 200 && !/[01]/.test(code); i++) code = (await createPairingCode(t.env, 'Phone')).code;
    const typed = code.replace(/0/g, 'o').replace(/1/g, 'l').toLowerCase();
    expect((await pair(typed, '10.3.3.3')).status).toBe(201);
  });
});

describe('scope enforcement', () => {
  it('ingest tokens are never an identity for /api or /app', async () => {
    const { token } = await createMachineToken(t.env, 'device', 'ingest');
    // Off localhost (no dev identity), a bearer token gets nothing.
    for (const path of ['/api/export?format=json', '/api/tokens', '/api/week', '/app', '/app/health']) {
      const r = await handleRequest(req(path, { token, host: 'https://rotreport.example' }), t.env);
      expect(r.status, path).toBe(403);
    }
  });

  it('off localhost, a missing or forged Access JWT fails closed', async () => {
    const forged = await handleRequest(req('/api/tokens', { host: 'https://rotreport.example', headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } }), t.env);
    expect(forged.status).toBe(403);
    const authorize = await handleRequest(req('/authorize?client_id=x', { host: 'https://rotreport.example' }), t.env);
    expect(authorize.status).toBe(403);
  });

  it('device routes require the ingest token and accept nothing else', async () => {
    for (const [path, method] of [['/ingest', 'POST'], ['/tags', 'POST'], ['/settings', 'GET'], ['/definitions/manifest.json', 'GET']] as const) {
      const r = await handleRequest(req(path, { method, body: method === 'POST' ? '{}' : undefined }), t.env);
      expect(r.status, path).toBe(401);
      const wrong = await handleRequest(req(path, { method, token: 'idt_not-a-real-token', body: method === 'POST' ? '{}' : undefined }), t.env);
      expect(wrong.status, path).toBe(401);
    }
  });

  it('revoked tokens stop working', async () => {
    const tk = await createMachineToken(t.env, 'temp', 'ingest');
    expect((await handleRequest(req('/settings', { token: tk.token }), t.env)).status).toBe(200);
    await handleRequest(apiReq(`/api/tokens/${tk.id}`, 'DELETE', {}), t.env);
    expect((await handleRequest(req('/settings', { token: tk.token }), t.env)).status).toBe(401);
  });

  it('dashboard writes need same-origin JSON (CSRF)', async () => {
    const noOrigin = await handleRequest(req('/api/tokens', { method: 'POST', body: '{"name":"x"}' }), t.env);
    expect(noOrigin.status).toBe(403);
    const form = await handleRequest(req('/api/tokens', { method: 'POST', body: 'name=x', headers: { Origin: ORIGIN, 'Content-Type': 'application/x-www-form-urlencoded' } }), t.env);
    expect(form.status).toBe(403);
    const ok = await handleRequest(apiReq('/api/tokens', 'POST', { name: 'script', scope: 'full' }), t.env);
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as { scope: string }).scope).toBe('ingest');
  });

  it('denies unknown paths by default and redirects / to /app', async () => {
    for (const p of ['/export', '/.env', '/admin', '/api', '/definitions']) expect((await handleRequest(req(p), t.env)).status, p).toBe(404);
    const root = await handleRequest(req('/'), t.env);
    expect(root.status).toBe(302);
    expect(root.headers.get('Location')).toBe(`${ORIGIN}/app`);
  });
});

describe('device settings and quotas', () => {
  it('serves settings with an ETag, 304 when unchanged, new ETag after a change or a tombstone', async () => {
    const { token } = await createMachineToken(t.env, 's', 'ingest');
    const a = await handleRequest(req('/settings', { token }), t.env);
    const etag = a.headers.get('ETag')!;
    const body = (await a.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['caps', 'exclusions', 'text_policy', 'thresholds', 'tombstones', 'version']);
    expect((await handleRequest(req('/settings', { token, headers: { 'If-None-Match': etag } }), t.env)).status).toBe(304);
    await handleRequest(apiReq('/api/settings', 'PUT', { exclusions: { extra_hosts: ['private.example'] } }), t.env);
    const b = await handleRequest(req('/settings', { token, headers: { 'If-None-Match': etag } }), t.env);
    expect(b.status).toBe(200);
    const etag2 = b.headers.get('ETag')!;
    expect(etag2).not.toBe(etag);
    await handleRequest(apiReq('/api/forget', 'POST', { target_type: 'domain', target: 'old.example', stop_recording: false }), t.env);
    const c = await handleRequest(req('/settings', { token, headers: { 'If-None-Match': etag2 } }), t.env);
    expect(c.status).toBe(200);
    expect(((await c.json()) as { tombstones: unknown[] }).tombstones).toEqual([expect.objectContaining({ target_type: 'domain', target: 'old.example' })]);
  });

  it('tells devices the newest extension release when configured (and changes the ETag)', async () => {
    const { token } = await createMachineToken(t.env, 'u', 'ingest');
    const plain = await handleRequest(req('/settings', { token }), t.env);
    expect(((await plain.json()) as Record<string, unknown>).client_updates).toBeUndefined();
    const env = { ...t.env, EXTENSION_LATEST: '0.2.0', EXTENSION_RELEASES_URL: 'https://example.com/releases' };
    const r = await handleRequest(req('/settings', { token, headers: { 'If-None-Match': plain.headers.get('ETag')! } }), env);
    expect(r.status).toBe(200);
    expect(((await r.json()) as Record<string, unknown>).client_updates).toEqual({ extension: { latest: '0.2.0', url: 'https://example.com/releases' } });
    const bad = await handleRequest(req('/settings', { token }), { ...t.env, EXTENSION_LATEST: 'latest' });
    expect(((await bad.json()) as Record<string, unknown>).client_updates).toBeUndefined();
  });

  it('caps can never exceed the hard maxima', async () => {
    await handleRequest(apiReq('/api/settings', 'PUT', { caps: { item_text: 99999, excerpt: 10_000, title: 5 } }), t.env);
    const { token } = await createMachineToken(t.env, 'c', 'ingest');
    const s = (await (await handleRequest(req('/settings', { token }), t.env)).json()) as { caps: Record<string, number> };
    expect(s.caps).toEqual({ item_text: 4000, excerpt: 500, title: 5 });
  });

  it('enforces per-token daily record quotas', async () => {
    await handleRequest(apiReq('/api/settings', 'PUT', { quotas: { records_per_day: 100 } }), t.env);
    const { token } = await createMachineToken(t.env, 'q', 'ingest');
    const send = (n: number) => handleRequest(req('/ingest', { method: 'POST', token, body: JSON.stringify({ records: Array.from({ length: n }, () => ({})) }) }), t.env);
    expect((await send(60)).status).toBe(200);
    const over = await send(60);
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toBe('quota_exceeded');
  });

  it('POST /tags writes a user label and null clears it', async () => {
    const { token } = await createMachineToken(t.env, 'p', 'ingest');
    const tag = (valued: boolean | null) => handleRequest(req('/tags', { method: 'POST', token, body: JSON.stringify({ target_type: 'domain', target: 'https://www.NYTimes.com/x', valued }) }), t.env);
    expect((await tag(true)).status).toBe(200);
    expect(await t.env.DB.prepare(`SELECT valued, valued_origin FROM label WHERE target = 'nytimes.com'`).first()).toEqual({ valued: 1, valued_origin: 'user' });
    await tag(null);
    expect(await t.env.DB.prepare(`SELECT valued, valued_origin FROM label WHERE target = 'nytimes.com'`).first()).toEqual({ valued: null, valued_origin: null });
    const bad = await handleRequest(req('/tags', { method: 'POST', token, body: JSON.stringify({ target_type: 'url', target: 'x', valued: true }) }), t.env);
    expect(bad.status).toBe(400);
  });
});

describe('definitions', () => {
  it('serves published rows byte-for-byte with an ETag', async () => {
    const body = '{"id":"x","version":"2026.12.17-1"}';
    await t.env.DB.prepare(`INSERT INTO definition (name, body, sha256, updated_at) VALUES ('x.json', ?, NULL, 1)`).bind(body).run();
    const { token } = await createMachineToken(t.env, 'd', 'ingest');
    const r = await handleRequest(req('/definitions/x.json', { token }), t.env);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe(body);
    const etag = r.headers.get('ETag')!;
    expect((await handleRequest(req('/definitions/x.json', { token, headers: { 'If-None-Match': etag } }), t.env)).status).toBe(304);
    expect((await handleRequest(req('/definitions/..%2Fsecrets.json', { token }), t.env)).status).toBe(404);
  });
});
