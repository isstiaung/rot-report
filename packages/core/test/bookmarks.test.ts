// 0.1.8: bookmarks. Quiet Feed's Save hands the save to the collector (recordSave), which records it on the item.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

// Quiet Feed's Undo on "Saved to Rot Report": recordUnsave takes the save back.
describe('recordUnsave', () => {
  it('withdraws a save: no saved_at or link, unsaved_at set, action back to none, emitted at once', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const at = h.t();
    expect(h.c.recordSave({ item_id: 'a2', url: 'https://feed.example.com/a2', at })).toBe(true);
    const before = h.items().length;
    h.advance(2000);
    expect(h.c.recordUnsave({ item_id: 'a2', at: h.t() })).toBe(true);
    expect(h.items().length).toBe(before + 1);
    const r = h.lastItem('a2')!;
    expect(r.saved_at).toBeUndefined();
    expect(r.url).toBeUndefined();
    expect(r.unsaved_at).toBe(h.t());
    expect(r.action).toBe('none');
    // Once withdrawn, it isn't saved any more.
    expect(h.c.recordUnsave({ item_id: 'a2', at: h.t() })).toBe(false);
    h.c.stop();
  });

  it('puts back the action the item had before the save', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.click(h.doc.querySelector('.like')!);
    expect(h.lastItem('a1')?.action).toBe('like');
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(true);
    expect(h.lastItem('a1')?.action).toBe('save');
    h.advance(1000);
    expect(h.c.recordUnsave({ item_id: 'a1', at: h.t() })).toBe(true);
    expect(h.lastItem('a1')).toMatchObject({ action: 'like', unsaved_at: h.t() });
    h.c.stop();
  });

  it('a "save" marker counts as the save to undo, and removing the marker alone withdraws nothing', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const el = h.doc.querySelector('.cell')!;
    el.setAttribute('data-ind-action', 'save');
    await h.flushMicro();
    expect(h.lastItem('a1')?.action).toBe('save');
    el.removeAttribute('data-ind-action');
    await h.flushMicro();
    h.c.flush();
    expect(h.lastItem('a1')).toMatchObject({ action: 'save' });
    expect(h.lastItem('a1')?.unsaved_at).toBeUndefined();
    expect(h.c.recordUnsave({ item_id: 'a1', at: h.t() })).toBe(true);
    expect(h.lastItem('a1')).toMatchObject({ action: 'none', unsaved_at: h.t() });
    h.c.stop();
  });

  it('returns false for an unknown item, an item that was not saved, or when nothing is recording', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    expect(h.c.recordUnsave({ item_id: 'not-on-this-page', at: h.t() })).toBe(false);
    expect(h.c.recordUnsave({ item_id: 'a1', at: h.t() })).toBe(false);
    expect(h.c.recordSave({ item_id: 'a2', url: 'https://feed.example.com/a2', at: h.t() })).toBe(true);
    h.c.stop();
    expect(h.c.recordUnsave({ item_id: 'a2', at: h.t() })).toBe(false);
  });

  it('save, undo, save again: saved, with a later saved_at and no unsaved_at', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const t0 = h.t();
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: t0 })).toBe(true);
    h.advance(1000);
    expect(h.c.recordUnsave({ item_id: 'a1', at: h.t() })).toBe(true);
    const unsavedAt = h.lastItem('a1')!.unsaved_at!;
    h.advance(1000);
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(true);
    const r = h.lastItem('a1')!;
    expect(r).toMatchObject({ action: 'save', url: 'https://feed.example.com/a1' });
    expect(r.saved_at).toBeGreaterThan(t0);
    expect(r.saved_at).toBeGreaterThan(unsavedAt);
    expect(r.unsaved_at).toBeUndefined();
    h.c.stop();
  });

  it('orders the times even if the clocks disagree: an undo is later than its save, a re-save later than the undo', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const t = h.t();
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: t })).toBe(true);
    expect(h.c.recordUnsave({ item_id: 'a1', at: t - 50 })).toBe(true);
    expect(h.lastItem('a1')!.unsaved_at).toBe(t + 1);
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: t - 100 })).toBe(true);
    expect(h.lastItem('a1')!.saved_at).toBe(t + 2);
    h.c.stop();
  });
});

// 0.1.10: the site's own bookmark button, anywhere in the normal feed.
describe('the site’s own bookmark button', () => {
  it('a press is a full save, emitted at once; pressing it off takes the save back', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const btn = h.doc.querySelector('.save')!;
    h.click(btn);
    expect(h.lastItem('a1')).toMatchObject({ action: 'save', saved_at: h.t() });
    btn.classList.add('on');
    h.advance(1000);
    h.click(btn);
    const r = h.lastItem('a1')!;
    expect(r).toMatchObject({ action: 'none', unsaved_at: h.t() });
    expect(r.saved_at).toBeUndefined();
    h.c.stop();
  });

  it('pressing it off counts for a post saved on an earlier visit', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const btn = h.doc.querySelector('.save')!;
    btn.classList.add('on');
    h.click(btn);
    expect(h.lastItem('a1')).toMatchObject({ action: 'none', unsaved_at: h.t() });
    h.c.stop();
  });

  it('a save by Quiet Feed and a press on the same post stay one save, with the link kept', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(true);
    h.click(h.doc.querySelector('.save')!);
    expect(h.lastItem('a1')).toMatchObject({ action: 'save', url: 'https://feed.example.com/a1' });
    expect(new Set(h.items().filter((i) => i.platform_item_id === 'a1').map((i) => i.id)).size).toBe(1);
    h.c.stop();
  });
});

// 0.1.11: only a press that the site itself acts on counts.
describe('middle and right clicks on the bookmark button', () => {
  it('save nothing and take nothing back', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const [b1, b2] = Array.from(h.doc.querySelectorAll('.save')) as [Element, Element];
    const aux = (el: Element, button: number) => el.dispatchEvent(new h.win.MouseEvent('auxclick', { bubbles: true, button }) as unknown as Event);
    aux(b1, 1);
    aux(b1, 2);
    expect(h.items().filter((i) => i.saved_at !== undefined || i.action === 'save')).toEqual([]);
    // A saved post stays saved.
    h.click(b2);
    b2.classList.add('on');
    h.advance(1000);
    aux(b2, 1);
    aux(b2, 2);
    expect(h.lastItem('a2')).toMatchObject({ action: 'save', saved_at: h.t() - 1000 });
    expect(h.items().some((i) => i.unsaved_at !== undefined)).toBe(false);
    h.c.stop();
  });

  it('a middle click on a link in a post still counts as opening it', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.doc.querySelector('.cell a.permalink')!.dispatchEvent(new h.win.MouseEvent('auxclick', { bubbles: true, button: 1 }) as unknown as Event);
    expect(h.lastItem('a1')).toMatchObject({ action: 'open' });
    h.c.stop();
  });
});

// The shipped definitions on hand-built pages where a post is already saved. Each page is loaded as it is and never
// changed before the press: happy-dom can keep a stale `:has()` answer after an attribute changes.
describe('pressing the bookmark off on the real definitions (saved-state fixtures)', () => {
  const sites = join(import.meta.dirname, '../../../sites');
  const load = (site: string, fixture: string) => {
    const def = JSON.parse(readFileSync(join(sites, site, 'site.json'), 'utf8')) as unknown;
    const html = readFileSync(join(sites, site, 'fixtures', `${fixture}.html`), 'utf8');
    const url = /fixture url=(\S+)/.exec(html)![1]!;
    return setup({ url, html, defs: [def], width: 1280 });
  };
  const cases: Array<[site: string, fixture: string, press: string, id: string, expected: 'unsave' | 'save']> = [
    ['x', 'desktop-profile-bookmarked', "[data-testid='removeBookmark'] svg", '1868000000000000401', 'unsave'],
    ['x', 'desktop-profile-bookmarked', "[data-testid='bookmark'] svg", '1868000000000000402', 'save'],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmark'][aria-pressed='true'] svg", '186900000000000010', 'unsave'],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmarked'] svg", '186900000000000021', 'unsave'],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='00 Bookmarks. Bookmarked'] svg", '186900000000000030', 'unsave'],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Remove from Bookmarks'] svg", '186900000000000041', 'unsave'],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmark'][aria-pressed='false'] svg", '186900000000000050', 'save'],
    ['instagram', 'desktop-home-saved', "svg[aria-label='Remove']", 'DSaaaaaaaa1', 'unsave'],
    ['instagram', 'desktop-home-saved', "svg[aria-label='Save']", 'DSaaaaaaaa3', 'save'],
    ['hn', 'desktop-comment-favorited', "a[href^='fave?']", '50990001', 'unsave'],
    ['hn', 'desktop-comment', "a[href^='fave?']", '50990001', 'save'],
  ];
  for (const [site, fixture, press, id, expected] of cases) {
    it(`${site} ${fixture}: ${press} is ${expected === 'unsave' ? 'an unsave' : 'a save'} of ${id}`, () => {
      const h = load(site, fixture);
      const el = h.doc.querySelector(press);
      expect(el, press).not.toBeNull();
      h.click(el!);
      const r = h.lastItem(id);
      if (expected === 'unsave') {
        expect(r).toMatchObject({ unsaved_at: h.t() });
        expect(r!.saved_at).toBeUndefined();
        expect(r!.action).not.toBe('save');
      } else {
        expect(r).toMatchObject({ action: 'save', saved_at: h.t() });
        expect(r!.unsaved_at).toBeUndefined();
      }
      // Only that post.
      expect(h.items().filter((i) => i.saved_at !== undefined || i.unsaved_at !== undefined).map((i) => i.platform_item_id)).toEqual([id]);
      h.c.stop();
    });
  }
});
