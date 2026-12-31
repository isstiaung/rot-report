import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Env } from './env';

export interface Identity {
  email: string;
  source: 'access' | 'dev';
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function isLocalhost(request: Request): boolean {
  const host = new URL(request.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function allowed(env: Env, email: string): boolean {
  const list = env.ALLOWED_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return list.includes(email.toLowerCase());
}

/**
 * Who is this browser request from? Verifies the Cloudflare Access JWT in code, so a
 * misconfigured Access policy fails closed (PRD §12). Returns null when unauthenticated.
 */
export async function getIdentity(request: Request, env: Env): Promise<Identity | null> {
  if (env.DEV_IDENTITY && isLocalhost(request)) {
    return allowed(env, env.DEV_IDENTITY) ? { email: env.DEV_IDENTITY, source: 'dev' } : null;
  }
  const team = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.ACCESS_AUD?.trim();
  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!team || !aud || !assertion) return null;

  let jwks = jwksCache.get(team);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksCache.set(team, jwks);
  }
  try {
    const { payload } = await jwtVerify(assertion, jwks, { issuer: `https://${team}`, audience: aud });
    const email = typeof payload.email === 'string' ? payload.email : null;
    if (!email || !allowed(env, email)) return null;
    return { email, source: 'access' };
  } catch {
    return null;
  }
}
