// 0.1.8: bookmarks. Quiet Feed's Save hands the save to the collector (recordSave), which records it on the item.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cell, feedHtml, setup } from './helpers/page';

afterEach(() => {
  vi.useRealTimers();
});

describe('recordSave', () => {
  it('marks a seen-on-this-page item saved, with time and permalink, and emits it at once', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const before = h.items().length;
    const at = h.t() - 500;
    expect(h.c.recordSave({ item_id: 'a2', url: 'https://feed.example.com/a2?utm_source=x#c', at })).toBe(true);
    expect(h.items().length).toBeGreaterThan(before); // emitted without waiting for a heartbeat
    expect(h.lastItem('a2')).toMatchObject({ action: 'save', saved_at: at, url: 'https://feed.example.com/a2' });
    h.c.stop();
  });

  it('keeps the save but drops a link to another site', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://evil.example/phish', at: h.t() })).toBe(true);
    const it = h.lastItem('a1')!;
    expect(it.action).toBe('save');
    expect(it.url).toBeUndefined();
    h.c.stop();
  });

  it('follows the text settings: no link when the site is set to "none"', () => {
    const h = setup({ html: feedHtml(cell('a1')), settings: { text_policy: { default: 'title_only', domains: { 'feed.example.com': 'none' } } } });
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(true);
    expect(h.lastItem('a1')?.url).toBeUndefined();
    h.c.stop();
  });

  it('returns false when nothing would record it', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    expect(h.c.recordSave({ item_id: 'not-on-this-page', url: 'https://feed.example.com/x', at: h.t() })).toBe(false);
    h.c.stop();
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(false);
    const plain = setup({ url: 'https://news.example.org/story', html: '<!doctype html><title>t</title><p>no adapter here</p>' });
    expect(plain.c.recordSave({ item_id: 'a1', url: 'https://news.example.org/a1', at: plain.t() })).toBe(false);
    plain.c.stop();
  });
});
