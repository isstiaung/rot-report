// End-to-end check against `wrangler dev` (default http://localhost:8787). Ported from spike 1 and grown.
// Plays an MCP client: discovery → DCR → PKCE authorize (dev identity) → consent → token → MCP tools → refresh,
// then machine tokens, pairing, ingest (validation + upsert), device settings, tags, scope enforcement, the real MCP
// data tools, revocation and deny-by-default. `npm run e2e` starts a fresh local server and runs this.
import crypto from 'node:crypto';

const BASE = process.env.BASE ?? 'http://localhost:8787';
// REMOTE=1: run against a deployed Worker behind Access. Only the public surface is exercised automatically;
// browser-only steps (Access login + consent) are checked to be protected, then done by hand from Claude Code / claude.ai.
const REMOTE = process.env.REMOTE === '1';
const RESOURCE = `${BASE}/mcp`;
const REDIRECT = 'http://127.0.0.1:33418/callback';
let failures = 0;
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`);
  if (!cond) failures++;
};
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const cookiesFrom = (res) => (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');

async function rpc(token, method, params, id = 1) {
  const res = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    const data = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop();
    try { body = data ? JSON.parse(data) : null; } catch { body = null; }
  }
  return { status: res.status, headers: res.headers, body, text };
}

async function mcpSession(token) {
  const init = await rpc(token, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'e2e', version: '0' },
  });
  const tools = await rpc(token, 'tools/list', {}, 2);
  const whoami = await rpc(token, 'tools/call', { name: 'whoami', arguments: {} }, 3);
  return { init, tools, whoami };
}

// 1. Unauthenticated MCP → 401 with resource metadata
{
  const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const www = res.headers.get('WWW-Authenticate') ?? '';
  ok(res.status === 401 && www.includes('resource_metadata'), 'unauthenticated /mcp → 401 + resource_metadata', www);
}

// 2. Discovery
const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
ok(prm.resource === RESOURCE && prm.authorization_servers?.length === 1, 'protected resource metadata', JSON.stringify(prm));
const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
ok(!!asm.authorization_endpoint && !!asm.token_endpoint && !!asm.registration_endpoint, 'authorization server metadata',
  `cimd=${asm.client_id_metadata_document_supported}`);

// 3. Dynamic client registration
const reg = await (await fetch(asm.registration_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    client_name: 'e2e client',
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  }),
})).json();
ok(!!reg.client_id, 'dynamic client registration', reg.client_id);

if (REMOTE) {
  for (const p of ['/authorize?client_id=x', '/app', '/api/tokens']) {
    const r = await fetch(BASE + p, { redirect: 'manual' });
    const loc = r.headers.get('Location') ?? '';
    ok(r.status === 302 && loc.includes('cloudflareaccess.com'), `${p} is behind Access`, `${r.status} ${loc.slice(0, 60)}`);
  }
  for (const p of ['/app', '/api/tokens']) {
    const r = await fetch(BASE + p, { headers: { 'Cf-Access-Jwt-Assertion': 'forged.jwt.value' }, redirect: 'manual' });
    ok(r.status !== 200, `${p} rejects a forged Access header`, String(r.status));
  }
  for (const p of ['/export/everything', '/.env']) {
    ok((await fetch(BASE + p)).status === 404, `${p} → 404`);
  }
  {
    const r = await fetch(`${BASE}/ingest`, { method: 'POST', body: '{"records":[]}' });
    ok(r.status === 401, '/ingest without token → 401', String(r.status));
  }
  console.log(failures ? `\n${failures} FAILED` : '\nREMOTE PUBLIC SURFACE OK. Now connect Claude Code and claude.ai by hand (README).');
  process.exit(failures ? 1 : 0);
}

// 4. Authorize (PKCE) → consent page
const verifier = b64url(crypto.randomBytes(32));
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
const state = b64url(crypto.randomBytes(12));
const authUrl = new URL(asm.authorization_endpoint);
Object.entries({
  response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge,
  code_challenge_method: 'S256', state, scope: 'full', resource: RESOURCE,
}).forEach(([k, v]) => authUrl.searchParams.set(k, v));
const consentRes = await fetch(authUrl, { redirect: 'manual' });
const consentHtml = await consentRes.text();
const handle = /name="handle" value="([^"]+)"/.exec(consentHtml)?.[1];
const cookie = cookiesFrom(consentRes);
ok(consentRes.status === 200 && !!handle && consentHtml.includes('127.0.0.1') && consentHtml.includes('on your computer'),
  'consent page shows redirect host + loopback warning');
ok(/frame-ancestors 'none'/.test(consentRes.headers.get('Content-Security-Policy') ?? ''), 'consent page cannot be framed');

// 4b. Forged POST without the binding cookie is refused
{
  const forged = await fetch(authUrl.origin + authUrl.pathname, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ handle, decision: 'approve' }),
  });
  ok(forged.status === 400, 'consent POST without binding cookie refused', String(forged.status));
}

// 5. Approve → redirect with code
const approve = await fetch(authUrl.origin + authUrl.pathname, {
  method: 'POST', redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
  body: new URLSearchParams({ handle, decision: 'approve' }),
});
const loc = new URL(approve.headers.get('Location') ?? 'http://x/');
const code = loc.searchParams.get('code');
ok(approve.status === 302 && loc.origin + loc.pathname === REDIRECT && !!code && loc.searchParams.get('state') === state,
  'approve → redirect with code + state', `iss=${loc.searchParams.get('iss')}`);

// 6. Token exchange
const tokRes = await fetch(asm.token_endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: reg.client_id, code_verifier: verifier, resource: RESOURCE }),
});
const tok = await tokRes.json();
ok(!!tok.access_token && !!tok.refresh_token && tok.scope?.includes('full'), 'code → access + refresh token', `scope=${tok.scope} expires_in=${tok.expires_in}`);

// 7. MCP with the OAuth token
{
  const { init, tools, whoami } = await mcpSession(tok.access_token);
  ok(init.status === 200 && !!init.body?.result, 'MCP initialize', `${init.status} proto=${init.body?.result?.protocolVersion}`);
  const names = (tools.body?.result?.tools ?? []).map((t) => t.name);
  const expected = ['whoami', 'items_seen', 'visits', 'search', 'weekly_summary', 'goal_progress', 'daily_aggregates'];
  ok(expected.every((n) => names.includes(n)), 'MCP tools/list', names.join(','));
  const who = whoami.body?.result?.content?.[0]?.text ?? '';
  ok(who.includes('dev@localhost') && who.includes('"via":"oauth"'), 'whoami via OAuth', who);
}

// 8. Refresh
{
  const r = await (await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: reg.client_id, resource: RESOURCE }),
  })).json();
  ok(!!r.access_token && r.access_token !== tok.access_token, 'refresh token rotates');
  const w = await rpc(r.access_token, 'tools/call', { name: 'whoami', arguments: {} });
  ok(w.status === 200, 'refreshed token works on /mcp', String(w.status));
}

// 9. Admin API (dev identity) needs same-origin JSON
const adminHeaders = { 'Content-Type': 'application/json', Origin: BASE };
{
  const noOrigin = await fetch(`${BASE}/api/tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
  ok(noOrigin.status === 403, 'admin POST without Origin refused (CSRF)', String(noOrigin.status));
}
const manual = await (await fetch(`${BASE}/api/tokens`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ name: 'e2e-script', scope: 'full' }) })).json();
ok(manual.token?.startsWith('idt_') && manual.scope === 'ingest', 'dashboard tokens are always ingest-only (scope ignored)', manual.scope);

// 10. Pairing → ingest token
const pc = await (await fetch(`${BASE}/api/pairing-codes`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ device_name: 'e2e phone' }) })).json();
ok(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(pc.code ?? ''), 'pairing code issued', pc.code);
const paired = await fetch(`${BASE}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pc.code.toLowerCase() }) });
const pj = await paired.json();
ok(paired.status === 201 && pj.token?.startsWith('idt_'), 'pair → ingest token (code case-insensitive)');
{
  const again = await fetch(`${BASE}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pc.code }) });
  ok(again.status === 400, 'pairing code is single use', String(again.status));
}
const ingestHeaders = { Authorization: `Bearer ${pj.token}`, 'Content-Type': 'application/json' };
{
  // Junk is rejected per record (not per batch) with a reason the device can act on.
  const ing = await fetch(`${BASE}/ingest`, { method: 'POST', headers: ingestHeaders, body: JSON.stringify({ records: [{ kind: 'visit' }, { type: 'item', id: 'X' }] }) });
  const ij = await ing.json();
  ok(ing.status === 200 && ij.accepted === 0 && ij.rejected?.length === 2, 'ingest rejects invalid records per record', JSON.stringify(ij));
}
const now = Date.now();
const ulid = (n) => `01E2E${String(now).slice(-8)}${String(n).padStart(13, '0')}`.slice(0, 26);
const base = { schema_version: 1, collector_version: '0.1.0', device_id: ulid(99), tz: 'Europe/London', utc_offset_min: 0 };
const visit = {
  ...base, type: 'visit', id: ulid(1), source: 'extension', url: 'https://news.example.com/zebra-migration', domain: 'news.example.com',
  title: 'Zebra migration reaches record numbers', excerpt: 'Herds crossed the river earlier than usual.', word_count: 1800,
  page_type: 'article', arrival: 'chosen', started_at: now - 600_000, last_heartbeat_at: now - 300_000, open_ms: 300_000,
  engaged_ms: 120_000, max_scroll_pct: 40, read_state: 'partial', blocker_active: false, feed_mode: 'normal',
};
const item = {
  ...base, type: 'item', id: ulid(2), visit_id: ulid(3), platform: 'x', platform_item_id: '1868000000000000001', kind: 'post',
  author: 'someone', text: 'Thinking about zebra stripes today', first_seen_at: now - 500_000, dwell_ms: 4000, max_visible_pct: 90,
  action: 'none', arrival: 'served',
};
const span = { ...base, type: 'focus_span', id: ulid(4), visit_id: ulid(1), started_at: now - 600_000, ended_at: now - 480_000, kind: 'focused' };
{
  const ing = await fetch(`${BASE}/ingest`, { method: 'POST', headers: ingestHeaders, body: JSON.stringify({ records: [visit, item, span] }) });
  const ij = await ing.json();
  ok(ing.status === 200 && ij.accepted === 3 && ij.rejected.length === 0, 'ingest with ingest token (visit, item, focus span)', JSON.stringify(ij));
  // Resend with a later heartbeat: monotonic merge.
  const again = await fetch(`${BASE}/ingest`, { method: 'POST', headers: ingestHeaders, body: JSON.stringify({ records: [{ ...visit, engaged_ms: 90_000, last_heartbeat_at: now - 200_000, ended_at: now - 200_000 }, { ...item, dwell_ms: 9000 }, span] }) });
  ok(again.status === 200 && (await again.json()).accepted === 3, 'resending is idempotent (upsert)');
}
{
  const s1 = await fetch(`${BASE}/settings`, { headers: ingestHeaders });
  const etag = s1.headers.get('ETag');
  const sj = await s1.json();
  ok(s1.status === 200 && !!etag && sj.caps?.item_text === 4000 && Array.isArray(sj.tombstones), 'GET /settings with ETag', etag);
  const s2 = await fetch(`${BASE}/settings`, { headers: { ...ingestHeaders, 'If-None-Match': etag } });
  ok(s2.status === 304, 'GET /settings If-None-Match → 304', String(s2.status));
  const t = await fetch(`${BASE}/tags`, { method: 'POST', headers: ingestHeaders, body: JSON.stringify({ target_type: 'domain', target: 'news.example.com', valued: true }) });
  ok(t.status === 200, 'POST /tags (write-only) with ingest token', String(t.status));
  const d = await fetch(`${BASE}/definitions/manifest.json`, { headers: ingestHeaders });
  ok(d.status === 404, 'definitions manifest 404 until published', String(d.status));
  const dn = await fetch(`${BASE}/definitions/manifest.json`);
  ok(dn.status === 401, 'definitions need the ingest token', String(dn.status));
}
for (const [label, t] of [['paired', pj.token], ['dashboard', manual.token]]) {
  const r = await rpc(t, 'tools/list', {});
  ok(r.status === 401, `${label} ingest token refused on /mcp (no read tokens exist)`, String(r.status));
}
{
  const call = async (name, args) => {
    const r = await rpc(tok.access_token, 'tools/call', { name, arguments: args }, 9);
    const text = r.body?.result?.content?.[0]?.text ?? '';
    try { return { r, data: JSON.parse(text), error: r.body?.result?.isError }; } catch { return { r, data: null, text }; }
  };
  const since = new Date(now - 86_400_000).toISOString();
  const until = new Date(now + 60_000).toISOString();
  const items = await call('items_seen', { since, until, platform: 'x' });
  ok(items.data?.items?.length === 1 && items.data.items[0].dwell_ms === 9000 && !('text' in items.data.items[0]), 'MCP items_seen (merged dwell, no text)', JSON.stringify(items.data?.items?.[0]?.dwell_ms));
  const visits = await call('visits', { since, until, domain: 'example.com' });
  const v0 = visits.data?.visits?.[0];
  ok(visits.data?.visits?.length === 1 && v0.engaged_ms === 120_000 && !!v0.end_at, 'MCP visits (max engaged, ended)', JSON.stringify({ engaged: v0?.engaged_ms, read: v0?.read_state }));
  const found = await call('search', { query: 'zebra' });
  ok(found.data?.visits?.length === 1 && found.data?.items?.length === 0, 'MCP search (words find page titles, never post text)', `${found.data?.visits?.length}/${found.data?.items?.length}`);
  const byAccount = await call('search', { account: 'someone', platform: 'x' });
  const p0 = byAccount.data?.items?.[0];
  ok(byAccount.data?.items?.length === 1 && p0.url === 'https://x.com/i/status/1868000000000000001' && !('text' in p0), 'MCP search (posts by account, with a link and no text)', JSON.stringify(p0));
  const week = await call('weekly_summary', { week: 'current' });
  ok(week.data?.panels?.headline?.engaged_ms === 120_000, 'MCP weekly_summary (current week panels)', String(week.data?.panels?.headline?.engaged_ms));
  const goals = await call('goal_progress', {});
  ok(Array.isArray(goals.data?.targets) && goals.data.valued_minutes === 2, 'MCP goal_progress (valued tag counted)', JSON.stringify({ valued: goals.data?.valued_minutes }));
  const day = new Date(now).toISOString().slice(0, 10);
  const agg = await call('daily_aggregates', { since: new Date(now - 2 * 86_400_000).toISOString().slice(0, 10), until: day });
  ok(Array.isArray(agg.data?.days), 'MCP daily_aggregates', `${agg.data?.days?.length} rows`);
  const bad = await call('visits', { since: 'not a date', until });
  ok(bad.error === true, 'MCP tool input errors are reported, not thrown');
}

// 10b. Forget a domain → tombstone reaches devices, resend is dropped.
{
  const f = await fetch(`${BASE}/api/forget`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ target_type: 'domain', target: 'example.com', stop_recording: false }) });
  const fj = await f.json();
  ok(f.status === 200 && fj.visits === 1, 'forget a domain (cascade)', JSON.stringify(fj));
  const sj = await (await fetch(`${BASE}/settings`, { headers: ingestHeaders })).json();
  ok(sj.tombstones?.some((t) => t.target_type === 'domain' && t.target === 'example.com'), 'tombstone served to devices');
  const re = await (await fetch(`${BASE}/ingest`, { method: 'POST', headers: ingestHeaders, body: JSON.stringify({ records: [visit] }) })).json();
  ok(re.accepted === 0 && re.rejected?.[0]?.reason === 'deleted', 'resent forgotten visit is dropped', JSON.stringify(re));
}
{
  const page = await fetch(`${BASE}/app`);
  const html = await page.text();
  ok(page.status === 200 && html.includes('class="when" aria-label="Weeks"') && !/<script(?![^>]*nonce=)[^>]*>/.test(html) && /script-src 'nonce-/.test(page.headers.get('Content-Security-Policy') ?? ''), 'dashboard renders with a strict CSP');
  for (const p of ['/app/sources', '/app/goals', '/app/devices', '/app/settings', '/app/health', '/app/data', '/app/search?q=zebra', '/app/search?category=technology&site=x', '/app/email']) {
    const r = await fetch(BASE + p);
    ok(r.status === 200, `dashboard ${p}`, String(r.status));
  }
  const ex = await fetch(`${BASE}/api/export?format=csv&table=items`);
  ok(ex.status === 200 && (ex.headers.get('Content-Type') ?? '').startsWith('text/csv'), 'CSV export');
}

// 11. Revocation
{
  await fetch(`${BASE}/api/tokens/${pj.token_id}`, { method: 'DELETE', headers: adminHeaders });
  const ing = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { Authorization: `Bearer ${pj.token}` }, body: '{"records":[]}' });
  ok(ing.status === 401, 'revoked ingest token refused', String(ing.status));
}

// 12. Deny by default + no identity off localhost
{
  const r = await fetch(`${BASE}/export/everything`);
  ok(r.status === 404, 'unknown path → 404', String(r.status));
  const g = await fetch(`${BASE}/.env`);
  ok(g.status === 404, '/.env → 404', String(g.status));
}

// 13. Pairing brute force is rate limited (run last: it locks pairing for this IP for 10 minutes)
{
  let last = 0;
  for (let i = 0; i < 7; i++) {
    last = (await fetch(`${BASE}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: `WRONG${i}CODE` }) })).status;
  }
  ok(last === 429, 'pairing brute force → 429 after 5 failures', String(last));
}

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
