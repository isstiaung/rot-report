import { AuthorizationError, CimdFetchError, type ConsentDescription } from '@cloudflare/workers-oauth-provider';
import type { AuthProps, Env } from './env';
import { getIdentity } from './identity';

export const SCOPE_FULL = 'full';

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function html(body: string, status = 200, headers = new Headers()) {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}.warn{background:#fff3cd;padding:.5rem .75rem;border-radius:6px}</style>
${body}`, { status, headers });
}

function consentPage(details: ConsentDescription, handle: string, email: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : 'This app registered itself, so its name is not verified.';
  return `<title>Allow ${name}?</title>
<h1>Allow ${name} to read your information diet?</h1>
<p>Signed in as <strong>${escape(email)}</strong>.</p>
<p>${origin} Access will be sent to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? '<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it (for example Claude Code).</p>' : ''}
<p>It will get <strong>full</strong> read access: everything you have recorded. You can revoke it from the dashboard.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button>
</form>`;
}

/** GET + POST /authorize. The browser reaches this through Cloudflare Access; the JWT is verified again here. */
export async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const identity = await getIdentity(request, env);
  if (!identity) {
    // Fail closed. In production Access sits in front of this path, so reaching here means
    // Access is missing or misconfigured.
    return html('<h1>Not signed in</h1><p>This page must be reached through Cloudflare Access.</p>', 403);
  }
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return html(consentPage(details, consent.handle, identity.email), 200, consent.headers);
    }
    if (request.method === 'POST') {
      const form = await request.formData();
      const handle = String(form.get('handle') ?? '');
      if (form.get('decision') !== 'approve') {
        const denied = await oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      // Interactive clients always get `full` (D-13: no other read scope exists).
      const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE_FULL] });
      const props: AuthProps = { userId: identity.email, via: 'oauth' };
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: identity.email,
        metadata: { approvedAt: Date.now() },
        scope: approved.request.scope,
        props,
      });
      approved.headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return new Response('Method not allowed', { status: 405 });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      return html(`<h1>Can't continue</h1><p>${escape(message ?? 'Invalid request')}</p><p>Start connecting again from the app.</p>`, 400);
    }
    throw error;
  }
}
