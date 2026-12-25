// Click origin (PRD §6.4): a link clicked inside a feed item. The page it opens inherits the
// item's arrival, so the content script reports the item to the service worker, which hands it to
// the new page's content script as `hints.openerItem`.
import { Adapter, SERVED_KINDS, type Arrival, type HooksMap } from '@rot-report/core';
import type { OpenerItem, SiteDefinition } from './types';

/** The part of core's collector this needs: its lookup of the one tracked item an element belongs to. */
interface ItemLookup {
  itemFor?: (el: Element) => { platform_item_id: string; arrival: Arrival } | null;
}

/** The arrival the collector holds for the clicked item, if it tracks it. Never the whole-page `debug()` dump: this runs on every click on an item link. */
function trackedArrival(collector: ItemLookup, itemEl: Element, platformItemId: string): Arrival | undefined {
  try {
    const hit = collector.itemFor?.(itemEl);
    return hit && hit.platform_item_id === platformItemId ? hit.arrival : undefined;
  } catch {
    return undefined;
  }
}

export function openerFromClick(
  target: EventTarget | null,
  definitions: readonly SiteDefinition[],
  collector: ItemLookup,
  hooks: HooksMap = {},
  loc: Location = location,
): { openerItem: OpenerItem; href: string } | null {
  if (!(target instanceof Element)) return null;
  const a = target.closest('a[href]') as HTMLAnchorElement | null;
  if (!a) return null;
  const href = a.href;
  if (!/^https?:/i.test(href)) return null;
  try {
    const u = new URL(href);
    if (u.origin === loc.origin && u.pathname === loc.pathname) return null; // in-page anchor
  } catch {
    return null;
  }
  const host = loc.hostname.toLowerCase();
  const def = definitions.find((d) => d.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
  if (!def) return null;
  const adapter = new Adapter(def, hooks[def.id] ?? {});
  const itemEl = a.closest(def.items.selector);
  if (!itemEl) return null;
  const env = { doc: itemEl.ownerDocument, path: loc.pathname, width: innerWidth };
  const item = adapter.extractItem(itemEl, env);
  if (!item?.id) return null;
  let arrival: Arrival = trackedArrival(collector, itemEl, item.id) ?? 'unknown';
  if (arrival === 'unknown') {
    if (SERVED_KINDS.has(item.kind)) arrival = 'served';
    else arrival = adapter.surface(env)?.arrival ?? 'unknown';
  }
  return { openerItem: { platform: def.id, platform_item_id: item.id, arrival }, href };
}
