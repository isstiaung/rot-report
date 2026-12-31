// Saves are no longer recorded. The collector still has recordSave and recordUnsave (hosts such as Quiet Feed call
// them) and definitions still name the sites' bookmark buttons, but none of it marks an item or sends anything.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemRecord } from '../src/types';
import { cell, feedHtml, setup } from './helpers/page';

afterEach(() => {
  vi.useRealTimers();
});

/** Items that carry anything a save used to leave. */
const withSave = (items: ItemRecord[]) => items.filter((i) => i.action === 'save' || 'saved_at' in i || 'unsaved_at' in i || 'url' in i);

describe('recordSave and recordUnsave', () => {
  it('answer false and change nothing, for an item on the page and for one that is not', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    h.see(h.doc.querySelectorAll('.cell')[1]!, 300);
    h.advance(1500);
    h.c.flush();
    const before = h.records.length;
    expect(h.c.recordSave({ item_id: 'a2', url: 'https://feed.example.com/a2', at: h.t() })).toBe(false);
    expect(h.c.recordUnsave({ item_id: 'a2', at: h.t() })).toBe(false);
    expect(h.c.recordSave({ item_id: 'not-on-this-page', url: 'https://feed.example.com/x', at: h.t() })).toBe(false);
    expect(h.records.length).toBe(before);
    h.advance(1000);
    h.c.flush();
    h.c.stop();
    expect(h.lastItem('a2')).toMatchObject({ action: 'none' });
    expect(withSave(h.items())).toEqual([]);
  });

  it('answer false when nothing is being recorded', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.c.stop();
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(false);
    expect(h.c.recordUnsave({ item_id: 'a1', at: h.t() })).toBe(false);
  });
});

describe('the site’s own bookmark button', () => {
  it('a press, and pressing it off, record nothing', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const btn = h.doc.querySelector('.save')!;
    h.click(btn);
    btn.classList.add('on');
    h.advance(1000);
    h.click(btn);
    h.c.flush();
    h.c.stop();
    expect(withSave(h.items())).toEqual([]);
    expect(h.items().filter((i) => i.action !== 'none')).toEqual([]);
  });

  it('an action taken before the press stays', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.click(h.doc.querySelector('.like')!);
    h.click(h.doc.querySelector('.save')!);
    expect(h.lastItem('a1')).toMatchObject({ action: 'like' });
    h.c.stop();
    expect(withSave(h.items())).toEqual([]);
  });

  it('a press right before the page changes is not taken for opening the post', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(1500);
    h.click(h.doc.querySelector('.save')!);
    await h.navigate('/p/a1');
    h.c.stop();
    expect(h.lastItem('a1')).toMatchObject({ action: 'none' });
  });

  it('a "save" marker on a post is ignored; other markers still count', async () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('a2')) });
    const [c1, c2] = Array.from(h.doc.querySelectorAll('.cell')) as [Element, Element];
    h.see(c1, 300);
    h.see(c2, 300);
    h.advance(1500);
    c1.setAttribute('data-ind-action', 'save');
    c2.setAttribute('data-ind-action', 'skip');
    await h.flushMicro();
    h.advance(200);
    h.c.flush();
    h.c.stop();
    expect(h.lastItem('a1')).toMatchObject({ action: 'none' });
    expect(h.lastItem('a2')).toMatchObject({ action: 'skip' });
    expect(withSave(h.items())).toEqual([]);
  });

  it('a middle click on a link in a post still counts as opening it', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.doc.querySelector('.cell a.permalink')!.dispatchEvent(new h.win.MouseEvent('auxclick', { bubbles: true, button: 1 }) as unknown as Event);
    expect(h.lastItem('a1')).toMatchObject({ action: 'open' });
    h.c.stop();
  });
});

// The shipped definitions still name each site's bookmark button (they are signed and stay as they are). Each page is
// loaded as it is and never changed before the press: happy-dom can keep a stale `:has()` answer after an attribute changes.
describe('bookmark buttons of the real definitions', () => {
  const sites = join(import.meta.dirname, '../../../sites');
  const load = (site: string, fixture: string) => {
    const def = JSON.parse(readFileSync(join(sites, site, 'site.json'), 'utf8')) as unknown;
    const html = readFileSync(join(sites, site, 'fixtures', `${fixture}.html`), 'utf8');
    const url = /fixture url=(\S+)/.exec(html)![1]!;
    return setup({ url, html, defs: [def], width: 1280 });
  };
  const cases: Array<[site: string, fixture: string, press: string]> = [
    ['x', 'desktop-profile-bookmarked', "[data-testid='removeBookmark'] svg"],
    ['x', 'desktop-profile-bookmarked', "[data-testid='bookmark'] svg"],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmark'][aria-pressed='true'] svg"],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmarked'] svg"],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Remove from Bookmarks'] svg"],
    ['x', 'desktop-home-2026-12-bookmarked', "button[aria-label='Bookmark'][aria-pressed='false'] svg"],
    ['instagram', 'desktop-home-saved', "svg[aria-label='Remove']"],
    ['instagram', 'desktop-home-saved', "svg[aria-label='Save']"],
    ['hn', 'desktop-comment-favorited', "a[href^='fave?']"],
    ['hn', 'desktop-comment', "a[href^='fave?']"],
  ];
  for (const [site, fixture, press] of cases) {
    it(`${site} ${fixture}: a press on ${press} records nothing about a save`, () => {
      const h = load(site, fixture);
      const el = h.doc.querySelector(press);
      expect(el, press).not.toBeNull();
      h.click(el!);
      h.advance(1000);
      h.c.flush();
      h.c.stop();
      expect(withSave(h.items())).toEqual([]);
      expect(h.items().filter((i) => i.action !== 'none')).toEqual([]);
    });
  }
});
