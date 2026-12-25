// Click origin (PRD §6.4): a link clicked inside a feed item. The page it opens inherits the
// item's arrival, so the content script reports the item to the service worker, which hands it to
// the new page's content script as `hints.openerItem`.
import { Adapter, SERVED_KINDS, type Arrival, type HooksMap } from '@rot-report/core';
import type { OpenerItem, SiteDefinition } from './types';

interface DebugLike {
  debug?: () => unknown;
}

function arrivalFromDebug(collector: DebugLike, platformItemId: string): { item?: Arrival; page?: Arrival } {
  try {
    const d = collector.debug?.() as
      | { items?: Array<{ platform_item_id?: string; id?: string; arrival?: Arrival }> | Record<string, { platform_item_id?: string; arrival?: Arrival }>; visit?: { arrival?: Arrival } | null; surface?: { arrival?: Arrival } | string | null }
      | undefined;
    const items = Array.isArray(d?.items) ? d.items : Object.values(d?.items ?? {});
    const hit = items.find((i) => i?.platform_item_id === platformItemId);
    const surfaceArrival = typeof d?.surface === 'object' && d?.surface ? d.surface.arrival : undefined;
    return { item: hit?.arrival, page: surfaceArrival ?? d?.visit?.arrival };
  } catch {
    return {};
  }
}

export function openerFromClick(
  target: EventTarget | null,
  definitions: readonly SiteDefinition[],
  collector: DebugLike,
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
  const fromDebug = arrivalFromDebug(collector, item.id);
  let arrival: Arrival = fromDebug.item ?? 'unknown';
  if (arrival === 'unknown') {
    if (SERVED_KINDS.has(item.kind)) arrival = 'served';
    else arrival = adapter.surface(env)?.arrival ?? fromDebug.page ?? 'unknown';
  }
  return { openerItem: { platform: def.id, platform_item_id: item.id, arrival }, href };
}
