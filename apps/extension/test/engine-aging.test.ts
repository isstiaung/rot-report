// What waits in the buffer ages on every sync run, also when nothing can be uploaded and no page is adding records.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordBuffer, TEXT_MAX_AGE_MS } from '../lib/buffer';
import { item, visit } from './helpers';

const store = new Map<string, unknown>();
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (k: string) => (store.has(k) ? { [k]: store.get(k) } : {}),
        set: async (o: Record<string, unknown>) => Object.entries(o).forEach(([k, v]) => store.set(k, v)),
      },
    },
    tabs: { query: async () => [], sendMessage: async () => undefined },
  },
}));
const { Engine } = await import('../lib/engine');

beforeEach(() => store.clear());

describe('a sync run that cannot upload', () => {
  it.each([
    ['the token was rejected', { failures: 0, rejectedTotal: 0, needsRepair: true }, 'needs-repair'],
    ['the server is failing and the next try is not due', { failures: 3, rejectedTotal: 0, nextAttemptAt: Date.now() + 600_000 }, 'backoff'],
  ])('still takes text older than a day out of the buffer (%s)', async (_name, status, reason) => {
    store.set('config', { serverUrl: 'https://rot.example', token: 'idt_test', pairedAt: 1 });
    store.set('status', status);
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const e = new Engine();
    await e.db.clearAll();
    // Buffered two days ago, with their text; the browser has been closed since.
    const then = Date.now() - 2 * TEXT_MAX_AGE_MS;
    await new RecordBuffer(e.db, () => then).add([
      item({ platform: 'x', author: 'sample_account', text: 'a post', first_seen_at: then }),
      visit({ domain: 'x.com', url: 'https://x.com/home', title: 'Home / X', excerpt: 'a post', started_at: then, last_heartbeat_at: then }),
    ]);
    expect(await e.sync()).toEqual({ kind: 'skipped', reason });
    expect(fetched).not.toHaveBeenCalled();
    const kept = (await e.buffer.all()).map((r) => r.rec);
    expect(kept).toHaveLength(2);
    expect(kept.find((r) => r.type === 'item')).toMatchObject({ author: 'sample_account' });
    expect(kept.find((r) => r.type === 'item')).not.toHaveProperty('text');
    expect(kept.find((r) => r.type === 'visit')).toMatchObject({ url: 'https://x.com/home', title: '', excerpt: '' });
    vi.unstubAllGlobals();
  });
});
