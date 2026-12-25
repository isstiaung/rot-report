// A click on a link inside a feed item: the page it opens inherits the item's arrival (lib/opener.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteDefinition } from '@rot-report/core';
import { openerFromClick } from '../lib/opener';

// The tests run without a DOM: just enough of an element for the click path.
class FakeElement {
  constructor(
    private attrs: Record<string, string>,
    private ancestors: Record<string, FakeElement> = {},
  ) {}
  ownerDocument = {};
  get href() {
    return this.attrs.href;
  }
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  closest(sel: string) {
    return this.ancestors[sel] ?? null;
  }
}

const DEF = {
  id: 'feedsite',
  name: 'Feed site',
  version: '2026.12.17-1',
  min_core: '0.1.0',
  hosts: ['feed.example.com'],
  layouts: [{ id: 'desktop', min_width: 0 }],
  surfaces: [{ id: 'feedsite:following', arrival: 'chosen', when: { path: '^/following$' } }],
  items: { selector: '.cell', id: { attr: 'data-id' }, default_kind: 'post' },
} as unknown as SiteDefinition;

const loc = { origin: 'https://feed.example.com', hostname: 'feed.example.com', pathname: '/following' } as Location;

function click() {
  const itemEl = new FakeElement({ 'data-id': '42' });
  const anchor = new FakeElement({ href: 'https://news.example/story' }, { '.cell': itemEl });
  (anchor as unknown as { ancestors: Record<string, FakeElement> }).ancestors['a[href]'] = anchor;
  return { itemEl, anchor: anchor as unknown as EventTarget };
}

beforeEach(() => {
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('innerWidth', 1200);
});
afterEach(() => vi.unstubAllGlobals());

describe('openerFromClick', () => {
  it('asks the collector about the one clicked item, never for its dump of every item on the page', () => {
    const { itemEl, anchor } = click();
    const debug = vi.fn(() => ({ items: [], visit: null }));
    const itemFor = vi.fn(() => ({ platform: 'feedsite', platform_item_id: '42', arrival: 'served' as const }));
    const hit = openerFromClick(anchor, [DEF], { debug, itemFor } as never, {}, loc);
    expect(hit).toEqual({ openerItem: { platform: 'feedsite', platform_item_id: '42', arrival: 'served' }, href: 'https://news.example/story' });
    expect(itemFor).toHaveBeenCalledWith(itemEl);
    expect(debug).not.toHaveBeenCalled();
  });

  it('an item the collector does not track yet takes the arrival of the surface it is on', () => {
    const { anchor } = click();
    const hit = openerFromClick(anchor, [DEF], { itemFor: () => null }, {}, loc);
    expect(hit?.openerItem).toEqual({ platform: 'feedsite', platform_item_id: '42', arrival: 'chosen' });
  });

  it('a link outside any item, or on a site without a definition, is nothing', () => {
    const bare = new FakeElement({ href: 'https://news.example/story' });
    (bare as unknown as { ancestors: Record<string, FakeElement> }).ancestors['a[href]'] = bare;
    expect(openerFromClick(bare as unknown as EventTarget, [DEF], {}, {}, loc)).toBeNull();
    expect(openerFromClick(click().anchor, [], {}, {}, loc)).toBeNull();
  });
});
