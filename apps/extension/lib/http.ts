// Small HTTP helpers for the device API (spec/api.md).
import type { Config } from './types';

export type Fetch = typeof fetch;

export class HttpError extends Error {
  constructor(
    public status: number,
    public code?: string,
    message?: string,
  ) {
    super(message ?? plainHttpError(status, code));
  }
}

/** A sentence a person can act on, for an HTTP failure from the server. */
export function plainHttpError(status: number, code?: string, description?: string): string {
  const tail = ` (HTTP ${status}${code ? `, ${code}` : ''})`;
  if (status === 401) return `The server rejected this device’s token. Pair this device again${tail}.`;
  if (status === 403) return `The server refused this request${tail}.`;
  if (status === 404) return `The server doesn’t have this address. Check the server URL is just https://your-domain${tail}.`;
  if (status === 413) return `That upload was too large for the server${tail}.`;
  if (status === 429) return `The server is busy. It will retry on its own${tail}.`;
  if (status >= 500) return `The server had a problem. It will retry on its own${tail}.`;
  return `${description ? `The server said: ${description}` : 'The server refused this request'}${tail}.`;
}

/** For network failures (no HTTP answer at all). */
export const plainNetworkError = (e: unknown): string => `Couldn’t reach the server. Check your connection and the server URL (${errStr(e)}).`;

/**
 * Keeps only the origin: a pasted dashboard link (https://host/app/devices), /mcp, a query or a
 * fragment all become https://host. Checks the scheme: https, or http only for local development.
 */
export function normalizeServerUrl(raw: string): string {
  let u: URL;
  const t = raw.trim();
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    throw new Error('That isn’t a web address. Enter your server like https://rotreport.example.com');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The server URL must start with https://');
  return u.origin;
}

export const NOT_A_SERVER = 'That address isn’t a Rot Report server. Use just https://your-domain (for example https://rotreport.example.com), not a dashboard link.';

/** What to tell the person when POST /pair didn't succeed. `contentType` and `code` come from the reply. */
export function pairFailureMessage(status: number, contentType: string | null, code?: string, description?: string): string {
  if (code === 'invalid_or_expired_code') return 'That code is wrong or expired. Make a new one on the dashboard (Devices → Pair a device).';
  if (code === 'too_many_attempts') return 'Too many attempts. Wait 10 minutes and try again.';
  const isJson = !!contentType && /json/i.test(contentType);
  // An HTML page (a login screen, a dashboard, someone else's site) or a 404/405: not our /pair.
  if (!isJson || status === 404 || status === 405) return NOT_A_SERVER;
  return plainHttpError(status, code, description);
}

/** For a 200 that isn't the API's JSON: a sign-in page after a redirect, a parked domain, a proxy's block page. */
export const NOT_THE_API = 'The server address answered, but not as Rot Report: a sign-in page or another site may be in front of it. Nothing was dropped, and it will retry on its own.';

/** The answer came from another origin than the paired server: a redirect took the request somewhere else. */
export function redirectedAway(res: Response, config: Pick<Config, 'serverUrl'>): boolean {
  if (!res.redirected) return false;
  try {
    return new URL(res.url).origin !== new URL(config.serverUrl).origin;
  } catch {
    return true;
  }
}

export function apiUrl(config: Pick<Config, 'serverUrl'>, path: string): string {
  return `${config.serverUrl.replace(/\/+$/, '')}${path}`;
}

export function authHeaders(config: Config, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${config.token}`, ...extra };
}

export async function errorFrom(res: Response): Promise<HttpError> {
  let code: string | undefined;
  let description: string | undefined;
  try {
    const j = (await res.json()) as { error?: string; description?: string };
    code = j.error;
    description = j.description;
  } catch {
    /* not JSON */
  }
  return new HttpError(res.status, code, plainHttpError(res.status, code, description));
}

export const errStr = (e: unknown): string => (e instanceof Error ? e.message : String(e));
