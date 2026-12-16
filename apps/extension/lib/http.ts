// Small HTTP helpers for the device API (spec/api.md).
import type { Config } from './types';

export type Fetch = typeof fetch;

export class HttpError extends Error {
  constructor(
    public status: number,
    public code?: string,
    message?: string,
  ) {
    super(message ?? `HTTP ${status}${code ? ` (${code})` : ''}`);
  }
}

/** Trims, drops a trailing slash, and checks the scheme: https, or http only for local development. */
export function normalizeServerUrl(raw: string): string {
  const u = new URL(raw.trim());
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The server URL must start with https://');
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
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
  return new HttpError(res.status, code, description ? `HTTP ${res.status} ${code ?? ''}: ${description}` : undefined);
}

export const errStr = (e: unknown): string => (e instanceof Error ? e.message : String(e));
