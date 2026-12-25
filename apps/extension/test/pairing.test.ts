// Pairing in the worker: what a change of server leaves behind, and what a page's offer to pair may do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSettings, SETTINGS_KEY } from '../lib/settings';
import { json, visit } from './helpers';

const store = new Map<string, unknown>();
const openOptionsPage = vi.fn(async () => {});
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (k: string) => (store.has(k) ? { [k]: store.get(k) } : {}),
        set: async (o: Record<string, unknown>) => Object.entries(o).forEach(([k, v]) => store.set(k, v)),
        remove: async (k: string | string[]) => [k].flat().forEach((x) => store.delete(x)),
      },
    },
    runtime: { openOptionsPage: () => openOptionsPage() },
    tabs: { query: async () => [], sendMessage: async () => undefined },
  },
}));
const { Engine } = await import('../lib/engine');

const OLD = 'https://old.example';
const NEW = 'https://new.example';

/** A server that pairs any code and then fails every other request, so nothing it sends can replace what is cached. */
function serverThatOnlyPairs() {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(String(url));
    if (String(url).endsWith('/pair')) return json(200, { token: 'idt_new', token_id: 't2', device_name: 'Test' });
    return json(503, { error: 'unavailable' });
  });
  return calls;
}

async function pairedEngine() {
  store.set('config', { serverUrl: OLD, token: 'idt_old', pairedAt: 1 });
  const e = new Engine();
  await e.db.clearAll();
  await e.buffer.add([visit({ id: 'V-old', url: 'https://reads.example/a', domain: 'reads.example' })]);
  await e.db.kvPut(SETTINGS_KEY, { settings: { version: 4, exclusions: { extra_hosts: ['kept-out.example'] } }, etag: '"v4"', fetchedAt: 1 });
  // The definitions are loaded once, as in a running worker, so that only a change of server tells pages to re-read.
  await e.definitions();
  return e;
}

beforeEach(() => {
  store.clear();
  openOptionsPage.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('pairing with another server', () => {
  it('drops the records waiting for the old server and the settings it gave, and tells open pages', async () => {
    const calls = serverThatOnlyPairs();
    const e = await pairedEngine();
    expect(await e.buffer.count()).toBe(1);
    expect(await e.pair(NEW, 'ABCDE-12345')).toMatchObject({ ok: true });
    expect(calls[0]).toBe(`${NEW}/pair`);
    expect(store.get('config')).toMatchObject({ serverUrl: NEW, token: 'idt_new' });
    expect(await e.buffer.count()).toBe(0);
    expect(await loadSettings(e.db)).toBeUndefined();
    expect(await e.settings()).toEqual({});
    expect(typeof store.get('bootRev')).toBe('number');
  });

  it('pairing again with the same server keeps both', async () => {
    serverThatOnlyPairs();
    const e = await pairedEngine();
    expect(await e.pair(`${OLD}/app/devices`, 'ABCDE-12345')).toMatchObject({ ok: true });
    expect(await e.buffer.count()).toBe(1);
    expect((await loadSettings(e.db))?.settings.version).toBe(4);
    expect(store.has('bootRev')).toBe(false);
  });

  it('a pairing that fails changes nothing', async () => {
    vi.stubGlobal('fetch', async () => json(400, { error: 'invalid_or_expired_code' }));
    const e = await pairedEngine();
    expect(await e.pair(NEW, 'ABCDE-12345')).toMatchObject({ ok: false });
    expect(store.get('config')).toMatchObject({ serverUrl: OLD });
    expect(await e.buffer.count()).toBe(1);
    expect((await loadSettings(e.db))?.settings.version).toBe(4);
  });
});
