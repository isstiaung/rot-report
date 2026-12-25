// Device settings cache (spec/api.md "Settings"): GET /settings with If-None-Match, on start and
// every 6 hours. The cache lives in IndexedDB so content scripts get it without a network call.
import { apiUrl, authHeaders, errorFrom, NOT_THE_API, redirectedAway, type Fetch } from './http';
import type { Db } from './idb';
import type { Config, DeviceSettings } from './types';

export interface SettingsCache {
  settings: DeviceSettings;
  etag?: string;
  fetchedAt: number;
}

export const SETTINGS_KEY = 'settings';
export const REFRESH_EVERY_MS = 6 * 60 * 60_000;

export async function loadSettings(db: Db): Promise<SettingsCache | undefined> {
  return db.kvGet<SettingsCache>(SETTINGS_KEY);
}

export type SettingsOutcome =
  | { kind: 'updated'; cache: SettingsCache }
  | { kind: 'unchanged'; cache: SettingsCache }
  | { kind: 'unauthorized' }
  | { kind: 'error'; error: string };

export async function refreshSettings(d: { db: Db; fetch: Fetch; config: Config; now: () => number }): Promise<SettingsOutcome> {
  const prev = await loadSettings(d.db);
  const headers = authHeaders(d.config, prev?.etag ? { 'if-none-match': prev.etag } : {});
  let res: Response;
  try {
    res = await d.fetch(apiUrl(d.config, '/settings'), { headers });
  } catch (e) {
    return { kind: 'error', error: `settings: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (res.status === 401) return { kind: 'unauthorized' };
  if (res.status === 304 && prev) {
    const cache = { ...prev, fetchedAt: d.now() };
    await d.db.kvPut(SETTINGS_KEY, cache);
    return { kind: 'unchanged', cache };
  }
  if (!res.ok) return { kind: 'error', error: `settings: ${(await errorFrom(res)).message}` };
  // A 200 that isn't the settings object (a sign-in page, another site) is an error like any other: it is not cached
  // over the real settings, and it must not throw, since the worker's start-up waits on this.
  let settings: DeviceSettings | null = null;
  try {
    if (!redirectedAway(res, d.config)) settings = (await res.json()) as DeviceSettings | null;
  } catch {
    /* not JSON */
  }
  if (!settings || typeof settings !== 'object' || typeof settings.version !== 'number') return { kind: 'error', error: `settings: ${NOT_THE_API}` };
  const cache: SettingsCache = { settings, etag: res.headers.get('etag') ?? undefined, fetchedAt: d.now() };
  await d.db.kvPut(SETTINGS_KEY, cache);
  return { kind: 'updated', cache };
}
