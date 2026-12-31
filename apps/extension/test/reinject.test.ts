import { describe, expect, it } from 'vitest';
import { PING, pingWith, reinjectContentScripts, type ReinjectApi } from '../lib/reinject';

function fakeApi(tabs: { id?: number; url?: string; discarded?: boolean }[], live: Set<number>, failInject = new Set<number>()) {
  const executed: number[] = [];
  const api: ReinjectApi = {
    query: async () => tabs,
    ping: async (id) => live.has(id),
    executeScript: async (id) => {
      if (failInject.has(id)) throw new Error('Cannot access contents of the page');
      executed.push(id);
    },
  };
  return { api, executed };
}

describe('re-injecting content scripts after an update', () => {
  it('injects into open web tabs whose content script is orphaned, skips live ones and non-web tabs', async () => {
    const { api, executed } = fakeApi(
      [
        { id: 1, url: 'https://news.ycombinator.com/' },
        { id: 2, url: 'https://x.com/home' }, // loaded after the update: already has a live copy
        { id: 3, url: 'chrome://extensions/' },
        { id: 4, url: 'https://example.com/', discarded: true },
        { id: 5, url: 'https://chromewebstore.google.com/' }, // can't be scripted
        { url: 'https://no-id.example/' },
      ],
      new Set([2]),
      new Set([5]),
    );
    const r = await reinjectContentScripts(api, 'content-scripts/content.js');
    expect(executed.sort()).toEqual([1]);
    expect(r).toEqual({ injected: [1], skipped: [2] });
  });

  it('a missing tabs API is not an error', async () => {
    const api: ReinjectApi = { query: async () => Promise.reject(new Error('no tabs')), ping: async () => false, executeScript: async () => {} };
    expect(await reinjectContentScripts(api, 'x.js')).toEqual({ injected: [], skipped: [] });
  });

  it('ping: true only for a live answer; no answer or an error times out to false', async () => {
    expect(await pingWith(async (_t, m) => ((m as { type: string }).type === PING ? { pong: true } : undefined))(1)).toBe(true);
    expect(await pingWith(async () => Promise.reject(new Error('Receiving end does not exist')))(1)).toBe(false);
    expect(await pingWith(() => new Promise(() => {}), 20)(1)).toBe(false);
    expect(await pingWith(async () => undefined)(1)).toBe(false);
  });
});
