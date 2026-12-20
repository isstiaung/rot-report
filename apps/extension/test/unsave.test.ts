// Quiet Feed's Undo on "Saved to Rot Report": { type: 'unsave', … } goes to the collector in that tab as recordUnsave
// and is answered like a save.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseExternalUnsave } from '../lib/bookmarks';
import { mergeItem } from '../lib/merge';
import { item } from './helpers';

const store = new Map<string, unknown>();
const sendMessage = vi.fn();
vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (k: string | string[]) => {
          const out: Record<string, unknown> = {};
          for (const key of Array.isArray(k) ? k : [k]) if (store.has(key)) out[key] = store.get(key);
          return out;
        },
        set: async (o: Record<string, unknown>) => {
          for (const [key, v] of Object.entries(o)) store.set(key, v);
        },
      },
    },
    tabs: { sendMessage: (...a: unknown[]) => sendMessage(...a) },
  },
}));

const { Engine } = await import('../lib/engine');

const good = { type: 'unsave', tabId: 7, platform: 'x', item_id: '2134039555636380132', url: 'https://x.com/a/status/2134039555636380132', at: 1797600005000 };

function engine() {
  const e = new Engine();
  const sync = vi.spyOn(e, 'sync').mockResolvedValue(undefined);
  return { e, sync };
}

beforeEach(() => {
  store.clear();
  store.set('config', { serverUrl: 'https://rot.example', token: 'tok' });
  sendMessage.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('unsave from Quiet Feed', () => {
  it('parses an unsave like a save; the link may be left out', () => {
    expect(parseExternalUnsave(good)).toEqual({ tabId: 7, platform: 'x', item_id: good.item_id, at: good.at });
    expect(parseExternalUnsave({ ...good, url: undefined })?.item_id).toBe(good.item_id);
    expect(parseExternalUnsave({ ...good, type: 'save' })).toBeNull();
    expect(parseExternalUnsave({ ...good, item_id: '../x' })).toBeNull();
  });

  it('ok: hands recordUnsave to the collector in that tab (top frame), then uploads at once', async () => {
    sendMessage.mockResolvedValue({ ok: true });
    const { e, sync } = engine();
    expect(await e.externalMessage(good)).toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'recordUnsave', item_id: good.item_id, at: good.at }, { frameId: 0 });
    await Promise.resolve();
    expect(sync).toHaveBeenCalled();
  });

  it('unknown item (or not saved): the collector says so, and nothing is uploaded', async () => {
    sendMessage.mockResolvedValue({ ok: false, reason: 'unknown_item' });
    const { e, sync } = engine();
    expect(await e.externalMessage(good)).toEqual({ ok: false, reason: 'unknown_item' });
    expect(sync).not.toHaveBeenCalled();
  });

  it('no tab: a missing tab id is a bad message; a tab with no collector is no_collector', async () => {
    const { e, sync } = engine();
    expect(await e.externalMessage({ ...good, tabId: undefined })).toEqual({ ok: false, reason: 'bad_message' });
    expect(sendMessage).not.toHaveBeenCalled();
    sendMessage.mockRejectedValue(new Error('Could not establish connection. Receiving end does not exist.'));
    expect(await e.externalMessage({ ...good, tabId: 999 })).toEqual({ ok: false, reason: 'no_collector' });
    expect(sync).not.toHaveBeenCalled();
  });

  it('answers unpaired / repair_needed like a save', async () => {
    const { e } = engine();
    store.set('status', { failures: 0, rejectedTotal: 0, needsRepair: true });
    expect(await e.externalMessage(good)).toEqual({ ok: false, reason: 'repair_needed' });
    store.delete('config');
    expect(await e.externalMessage(good)).toEqual({ ok: false, reason: 'unpaired' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('a save still goes the save way', async () => {
    sendMessage.mockResolvedValue({ ok: true });
    const { e } = engine();
    expect(await e.externalMessage({ ...good, type: 'save' })).toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith(7, { type: 'recordSave', item_id: good.item_id, url: good.url, at: good.at }, { frameId: 0 });
  });
});

describe('buffer merge of a save and its Undo (mirrors the server)', () => {
  const save = item({ action: 'save', saved_at: 1000, url: 'https://x.com/a/status/1' });
  const undo = item({ action: 'none', unsaved_at: 2000 });
  it('a buffered save then its Undo: one row with no save, no link, action back', () => {
    const m = mergeItem(save, undo);
    expect(m).toMatchObject({ action: 'none', unsaved_at: 2000 });
    expect(m.saved_at).toBeUndefined();
    expect(m.url).toBeUndefined();
  });
  it('a stale save after the Undo stays withdrawn; a newer save counts', () => {
    const stale = mergeItem(mergeItem(save, undo), save);
    expect(stale.saved_at).toBeUndefined();
    expect(stale.action).toBe('none');
    const again = mergeItem(mergeItem(save, undo), item({ action: 'save', saved_at: 3000, url: 'https://x.com/a/status/1' }));
    expect(again).toMatchObject({ action: 'save', saved_at: 3000, unsaved_at: 2000, url: 'https://x.com/a/status/1' });
  });
});
