import { describe, expect, it } from 'vitest';
import { parseExternalSave } from '../lib/bookmarks';

const good = { type: 'save', tabId: 7, platform: 'x', item_id: '2134039555636380132', url: 'https://x.com/a/status/2134039555636380132', at: 1797600000000 };

describe('saves from Quiet Feed', () => {
  it('accepts a well-formed save', () => {
    expect(parseExternalSave(good)).toEqual({ tabId: 7, platform: 'x', item_id: good.item_id, url: good.url, at: good.at });
    expect(parseExternalSave({ ...good, platform: 'instagram', item_id: 'C9x_Ab-12Q' })?.item_id).toBe('C9x_Ab-12Q');
  });
  it.each([
    ['another message type', { ...good, type: 'isRecording' }],
    ['no tab', { ...good, tabId: undefined }],
    ['an unknown platform', { ...good, platform: 'hn' }],
    ['an id with odd characters', { ...good, item_id: '../../etc' }],
    ['a huge url', { ...good, url: 'https://x.com/' + 'a'.repeat(600) }],
    ['no time', { ...good, at: 'now' }],
  ])('refuses %s', (_l, m) => {
    expect(parseExternalSave(m)).toBeNull();
  });
});
