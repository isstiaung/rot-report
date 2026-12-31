// Pairing in the worker: what a change of server leaves behind, and what a page's offer to pair may do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clickedJustNow, connectHeld, OFFER_GAP_MS, OFFER_HOLD_MS, replaceWarning } from '../lib/pair-offer';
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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

describe('a page’s offer to pair', () => {
  const page = (origin: string) => ({ url: `${origin}/app/devices`, frameId: 0 });

  it('counts only while the browser says the page was just clicked', () => {
    expect(clickedJustNow({ userActivation: { isActive: true } })).toBe(true);
    expect(clickedJustNow({ userActivation: { isActive: false } })).toBe(false);
    // A browser that doesn't say: no offer, pairing by hand still works.
    expect(clickedJustNow({})).toBe(false);
    expect(clickedJustNow(undefined)).toBe(false);
  });

  it('a second offer within a few seconds is ignored: settings open once and the first offer stands', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const e = new Engine();
    expect(await e.offerPairing(page(OLD), 'ABCDE-12345', 'Laptop')).toEqual({ ok: true });
    vi.advanceTimersByTime(OFFER_GAP_MS - 1);
    expect(await e.offerPairing(page(NEW), 'ZZZZZ-99999')).toMatchObject({ ok: false });
    expect(await e.offerPairing(page(OLD), 'ABCDE-12345')).toMatchObject({ ok: false });
    expect(openOptionsPage).toHaveBeenCalledTimes(1);
    expect(store.get('pairOffer')).toEqual({ serverUrl: OLD, code: 'ABCDE-12345', deviceName: 'Laptop', at: 1_000_000 });
    // Later, a new offer is taken as before.
    vi.advanceTimersByTime(1);
    expect(await e.offerPairing(page(NEW), 'ZZZZZ-99999')).toEqual({ ok: true });
    expect(openOptionsPage).toHaveBeenCalledTimes(2);
    expect(store.get('pairOffer')).toMatchObject({ serverUrl: NEW, code: 'ZZZZZ-99999' });
  });

  it('an offer from another server than the paired one records what it would replace', async () => {
    store.set('config', { serverUrl: OLD, token: 'idt_old', pairedAt: 1 });
    await new Engine().offerPairing(page(NEW), 'ABCDE-12345');
    expect(store.get('pairOffer')).toMatchObject({ serverUrl: NEW, replaces: OLD });
    // The paired server itself, or a browser that is not paired: nothing is replaced.
    await new Engine().offerPairing(page(OLD), 'ABCDE-12345');
    expect(store.get('pairOffer')).not.toHaveProperty('replaces');
    store.delete('config');
    await new Engine().offerPairing(page(NEW), 'ABCDE-12345');
    expect(store.get('pairOffer')).not.toHaveProperty('replaces');
  });

  it('the settings page names both servers when connecting would replace one, and holds Connect for a second', () => {
    const warning = replaceWarning({ serverUrl: NEW, replaces: OLD });
    expect(warning).toContain(`connected to ${OLD}`);
    expect(warning).toContain(`replaces that with ${NEW}`);
    expect(replaceWarning({ serverUrl: NEW })).toBe('');
    expect(replaceWarning({ serverUrl: NEW, replaces: NEW })).toBe('');
    expect(connectHeld(5_000, 5_000)).toBe(true);
    expect(connectHeld(5_000, 5_000 + OFFER_HOLD_MS - 1)).toBe(true);
    expect(connectHeld(5_000, 5_000 + OFFER_HOLD_MS)).toBe(false);
    expect(connectHeld(undefined, 5_000)).toBe(false);
  });
});
