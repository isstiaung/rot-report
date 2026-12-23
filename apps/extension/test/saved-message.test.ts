// A press on the site's own bookmark button: once stored, Quiet Feed is told so it can show "Saved to Rot Report".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QUIET_FEED_ID } from '../lib/bookmarks';
import { item } from './helpers';

const store = new Map<string, unknown>();
const external = vi.fn();
const toTab = vi.fn();
vi.mock('wxt/browser', () => ({
  browser: {
    storage: { local: { get: async (k: string) => (store.has(k) ? { [k]: store.get(k) } : {}), set: async (o: Record<string, unknown>) => Object.entries(o).forEach(([k, v]) => store.set(k, v)) } },
    runtime: { sendMessage: (...a: unknown[]) => external(...a) },
    tabs: { sendMessage: (...a: unknown[]) => toTab(...a) },
  },
}));
vi.mock('../lib/rollup', async (orig) => ({ ...(await orig<object>()), rollupAdd: async () => {} }));
const { Engine } = await import('../lib/engine');

const add = vi.fn();
function engine() {
  const e = new Engine();
  vi.spyOn(e, 'sync').mockResolvedValue(undefined);
  vi.spyOn(e, 'settings').mockResolvedValue({});
  (e as unknown as { buffer: unknown }).buffer = { add };
  return e;
}
const tab = { tab: { id: 7 } } as Parameters<InstanceType<typeof Engine>['ingest']>[1];
const saved = (over = {}) => item({ platform: 'x', platform_item_id: '55', action: 'save', saved_at: Date.now(), ...over });

beforeEach(() => {
  store.clear();
  store.set('config', { serverUrl: 'https://rot.example', token: 'tok' });
  external.mockReset().mockResolvedValue({ ok: true });
  toTab.mockReset().mockResolvedValue({ ok: true });
  add.mockReset().mockResolvedValue({ added: 1, evicted: 0 });
});

describe('telling Quiet Feed about a save', () => {
  it('once per save, with the tab and post; a later save of the same post counts again', async () => {
    const e = engine();
    const s = saved();
    await e.ingest([s], tab);
    await e.ingest([{ ...s, dwell_ms: 9000 }], tab);
    expect(external.mock.calls).toEqual([[QUIET_FEED_ID, { type: 'saved', tabId: 7, item_id: '55' }]]);
    await e.ingest([saved({ saved_at: s.saved_at! + 1 })], tab);
    expect(external).toHaveBeenCalledTimes(2);
  });

  it('only after it is stored', async () => {
    add.mockRejectedValue(new Error('disk full'));
    await expect(engine().ingest([saved()], tab)).rejects.toThrow('disk full');
    expect(external).not.toHaveBeenCalled();
  });

  it('not for unsaves, old saves, plain posts, or a save Quiet Feed asked for', async () => {
    const e = engine();
    await e.ingest([item({ platform: 'x', platform_item_id: '1', unsaved_at: Date.now() }), saved({ platform_item_id: '2', saved_at: Date.now() - 60_000 }), item({ platform: 'x', platform_item_id: '3' })], tab);
    await e.externalMessage({ type: 'save', tabId: 7, platform: 'x', item_id: '55', url: 'https://x.com/a/status/55', at: Date.now() });
    await e.ingest([saved()], tab);
    expect(external).not.toHaveBeenCalled();
  });

  it('not for a save taken back in the same batch (pressed on and off before the page sent it); a save after that is told', async () => {
    const e = engine();
    const now = Date.now();
    const s = saved({ saved_at: now - 400 });
    const off = item({ platform: 'x', platform_item_id: '55', action: 'none', unsaved_at: now - 200 });
    await e.ingest([s, off], tab);
    expect(external).not.toHaveBeenCalled();
    // On, off and on again in one batch: one message, for the save that stands.
    await e.ingest([s, off, saved({ saved_at: now - 100 })], tab);
    expect(external.mock.calls).toEqual([[QUIET_FEED_ID, { type: 'saved', tabId: 7, item_id: '55' }]]);
    // Another post in the batch is not affected by the first one's Undo.
    await e.ingest([s, off, saved({ platform_item_id: '56', saved_at: now - 300 })], tab);
    expect(external.mock.calls.at(-1)).toEqual([QUIET_FEED_ID, { type: 'saved', tabId: 7, item_id: '56' }]);
    expect(external).toHaveBeenCalledTimes(2);
  });

  it('after Quiet Feed took its own save back, a press on the site’s button is told again', async () => {
    const e = engine();
    const ask = { tabId: 7, platform: 'x', item_id: '55', url: 'https://x.com/a/status/55', at: Date.now() };
    await e.externalMessage({ type: 'save', ...ask });
    // An Undo the collector did not carry out leaves the save, and the mark, in place.
    toTab.mockResolvedValueOnce({ ok: false, reason: 'unknown_item' });
    expect(await e.externalMessage({ type: 'unsave', ...ask })).toEqual({ ok: false, reason: 'unknown_item' });
    await e.ingest([saved()], tab);
    expect(external).not.toHaveBeenCalled();
    expect(await e.externalMessage({ type: 'unsave', ...ask })).toEqual({ ok: true });
    await e.ingest([saved({ saved_at: Date.now() + 1 })], tab);
    expect(external.mock.calls).toEqual([[QUIET_FEED_ID, { type: 'saved', tabId: 7, item_id: '55' }]]);
  });

  it('a save Quiet Feed asked for and the collector declined keeps its mark: the press Quiet Feed then makes itself is not told', async () => {
    const e = engine();
    toTab.mockResolvedValueOnce({ ok: false, reason: 'unknown_item' });
    await e.externalMessage({ type: 'save', tabId: 7, platform: 'x', item_id: '55', url: 'https://x.com/a/status/55', at: Date.now() });
    await e.ingest([saved()], tab);
    expect(external).not.toHaveBeenCalled();
  });

  it('Quiet Feed missing: the save still counts, and nothing throws', async () => {
    external.mockRejectedValue(new Error('Could not establish connection'));
    expect(await engine().ingest([saved()], tab)).toMatchObject({ ok: true });
    external.mockImplementation(() => { throw new Error('Invalid extension id'); });
    expect(await engine().ingest([saved()], tab)).toMatchObject({ ok: true });
  });
});
