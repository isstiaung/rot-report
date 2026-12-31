import { describe, expect, it } from 'vitest';
import { RecordBuffer } from '../lib/buffer';
import { loadSettings, refreshSettings } from '../lib/settings';
import type { Config, DeviceSettings } from '../lib/types';
import { fakeFetch, freshDb, json, visit } from './helpers';

const config: Config = { serverUrl: 'https://rr.example', token: 'idt_x', pairedAt: 0 };

describe('settings cache', () => {
  it('stores settings + ETag, sends If-None-Match, handles 304, applies tombstones', async () => {
    const db = freshDb();
    let current: DeviceSettings = { version: 1, exclusions: { extra_hosts: ['a.org'] }, tombstones: [] };
    let etag = '"v1"';
    const ff = fakeFetch((_u, init) => {
      const inm = (init.headers as Record<string, string>)['if-none-match'];
      if (inm === etag) return json(304, null);
      return json(200, current, { etag });
    });
    const now = () => 5;
    const r1 = await refreshSettings({ db, fetch: ff.fetch, config, now });
    expect(r1.kind).toBe('updated');
    expect(ff.calls[0]!.url).toBe('https://rr.example/settings');
    expect((ff.calls[0]!.init.headers as Record<string, string>)['if-none-match']).toBeUndefined();
    expect((await loadSettings(db))?.etag).toBe('"v1"');

    const r2 = await refreshSettings({ db, fetch: ff.fetch, config, now });
    expect(r2.kind).toBe('unchanged');
    expect((ff.calls[1]!.init.headers as Record<string, string>)['if-none-match']).toBe('"v1"');

    // A deletion on the dashboard: new version with a tombstone; the device purges its buffer.
    const buf = new RecordBuffer(db);
    await buf.add([visit({ id: 'keep', domain: 'b.org' }), visit({ id: 'gone', domain: 'a.org' })]);
    current = { ...current, version: 2, tombstones: [{ target_type: 'domain', target: 'a.org', at: Date.UTC(2027, 0, 1) }] };
    etag = '"v2"';
    const r3 = await refreshSettings({ db, fetch: ff.fetch, config, now });
    expect(r3.kind).toBe('updated');
    if (r3.kind !== 'updated') return;
    expect(await buf.purge(r3.cache.settings.tombstones ?? [])).toBe(1);
    expect((await buf.all()).map((e) => (e.rec as { id: string }).id)).toEqual(['keep']);
  });

  it.each([
    ['a sign-in page', () => new Response('<!doctype html><title>Sign in</title>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['an empty body', () => new Response('', { status: 200 })],
    ['JSON that is not settings', () => json(200, { ok: true })],
    ['null', () => json(200, null)],
    [
      'settings from another origin after a redirect',
      () => {
        const res = json(200, { version: 9 });
        Object.defineProperty(res, 'redirected', { value: true });
        Object.defineProperty(res, 'url', { value: 'https://login.example/settings' });
        return res;
      },
    ],
  ])('200 with %s is a settings error, not a crash, and the cache is kept', async (_name, reply) => {
    const db = freshDb();
    await refreshSettings({ db, fetch: fakeFetch(() => json(200, { version: 3 }, { etag: '"x"' })).fetch, config, now: () => 1 });
    const out = await refreshSettings({ db, fetch: fakeFetch(reply).fetch, config, now: () => 2 });
    expect(out.kind).toBe('error');
    if (out.kind === 'error') expect(out.error).toMatch(/^settings: .*not as Rot Report/);
    expect(await loadSettings(db)).toMatchObject({ settings: { version: 3 }, etag: '"x"', fetchedAt: 1 });
  });

  it('401 and errors are reported, the cache is kept', async () => {
    const db = freshDb();
    const ok = fakeFetch(() => json(200, { version: 3 }, { etag: '"x"' }));
    await refreshSettings({ db, fetch: ok.fetch, config, now: () => 1 });
    const unauth = fakeFetch(() => json(401, { error: 'unauthorized' }));
    expect((await refreshSettings({ db, fetch: unauth.fetch, config, now: () => 2 })).kind).toBe('unauthorized');
    const down = fakeFetch(() => {
      throw new TypeError('offline');
    });
    expect((await refreshSettings({ db, fetch: down.fetch, config, now: () => 3 })).kind).toBe('error');
    expect((await loadSettings(db))?.settings.version).toBe(3);
  });
});
