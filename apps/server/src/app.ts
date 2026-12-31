/**
 * Everything except /mcp and the OAuth endpoints (those are OAuthProvider's). Deny by default: unknown paths are 404.
 *
 * | Path | Who |
 * |---|---|
 * | /pair | public, rate limited, needs a live pairing code |
 * | /ingest, /tags, /settings, /definitions/* | ingest token (send-only) |
 * | /authorize, /app/*, /api/* | Cloudflare Access + JWT verified in code |
 */
import { iconResponse } from './icons';
import { handleApi } from './api';
import { handleAuthorize } from './authorize';
import { handleDashboard } from './dashboard';
import { serveDefinition } from './definitions';
import type { Env } from './env';
import { MAX_INGEST_BYTES, MAX_INGEST_RECORDS, ingestRecords } from './ingest';
import { normalizeTagTarget, setUserTag } from './labels';
import { deviceSettingsResponse, loadSettings } from './settings';
import { bearerMachineToken, consumeQuota, redeemPairingCode, revokeMachineToken } from './tokens';
import { errorJson, json, notFound } from './util';

export async function handleRequest(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const origin = env.PUBLIC_ORIGIN.replace(/\/$/, '');

  if (method === 'GET') {
    const icon = iconResponse(path);
    if (icon) return icon;
  }
  if (path === '/authorize') return handleAuthorize(request, env);

  if (path === '/pair' && method === 'POST') {
    // Unknown body fields are ignored (spec/api.md).
    const body = (await request.json().catch(() => ({}))) as { code?: unknown; device_name?: unknown };
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const reported = typeof body.device_name === 'string' ? body.device_name : null;
    // A device pairing again sends its current token: that token is replaced, so old ones don't pile up.
    const previous = await bearerMachineToken(env, request);
    const result = await redeemPairingCode(env, typeof body.code === 'string' ? body.code : '', ip, reported);
    if (result.ok && previous && previous.id !== result.tokenId) await revokeMachineToken(env, previous.id);
    return result.ok
      ? json({ token: result.token, token_id: result.tokenId, device_name: result.deviceName }, 201)
      : errorJson(result.error, result.status);
  }

  // ---------------------------------------------------------------- device API (ingest tokens)
  const deviceRoute =
    (path === '/ingest' && method === 'POST') ||
    (path === '/tags' && method === 'POST') ||
    (path === '/settings' && method === 'GET') ||
    (path.startsWith('/definitions/') && method === 'GET');
  if (deviceRoute) {
    const token = await bearerMachineToken(env, request);
    if (!token) return errorJson('invalid_token', 401);

    if (path === '/ingest') {
      const declared = Number(request.headers.get('Content-Length') ?? 0);
      if (declared > MAX_INGEST_BYTES) return errorJson('too_large', 413, 'Split the batch (max 1 MB, 500 records).');
      const text = await request.text();
      const bytes = new TextEncoder().encode(text).length;
      if (bytes > MAX_INGEST_BYTES) return errorJson('too_large', 413, 'Split the batch (max 1 MB, 500 records).');
      let parsed: { records?: unknown; sent_at?: unknown };
      try {
        parsed = JSON.parse(text);
      } catch {
        return errorJson('invalid_json', 400);
      }
      if (!parsed || !Array.isArray(parsed.records)) return errorJson('invalid_body', 400, 'Expected { "records": [...] }.');
      if (parsed.records.length > MAX_INGEST_RECORDS) return errorJson('too_large', 413, 'Split the batch (max 1 MB, 500 records).');
      const settings = await loadSettings(env.DB);
      if (!(await consumeQuota(env, token.id, parsed.records.length, bytes, settings.quotas))) return errorJson('quota_exceeded', 429, 'Daily quota for this token reached.');
      const headerTime = Number(request.headers.get('X-Device-Time'));
      const deviceTime = typeof parsed.sent_at === 'number' ? parsed.sent_at : Number.isFinite(headerTime) && headerTime > 0 ? headerTime : null;
      const result = await ingestRecords(env, parsed.records, { tokenId: token.id, deviceTime });
      return json(result);
    }

    if (path === '/tags') {
      const b = (await request.json().catch(() => ({}))) as { target_type?: unknown; target?: unknown; valued?: unknown };
      const t = normalizeTagTarget(b.target_type, b.target);
      if (!t || !(b.valued === true || b.valued === false || b.valued === null)) return errorJson('invalid_tag', 400);
      await setUserTag(env.DB, t.target_type, t.target, b.valued as boolean | null);
      return json({ ok: true });
    }

    if (path === '/settings')
      return deviceSettingsResponse(env.DB, request.headers.get('If-None-Match'), { latest: env.EXTENSION_LATEST, url: env.EXTENSION_RELEASES_URL });

    return serveDefinition(env.DB, path.slice('/definitions/'.length), request.headers.get('If-None-Match'));
  }

  if (path.startsWith('/api/')) return handleApi(request, env, path, ctx);
  // Dashboard lives under /app so the Access application can protect /app, /api and /authorize by path while
  // /mcp, /oauth/*, /.well-known/*, /pair, /ingest, /tags, /settings and /definitions stay reachable for clients.
  if ((path === '/app' || path.startsWith('/app/')) && method === 'GET') return handleDashboard(request, env, path);
  if (path === '/' && method === 'GET') return Response.redirect(`${origin}/app`, 302);

  return notFound();
}
