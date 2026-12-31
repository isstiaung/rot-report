/** Runs one site definition against a page: layout, page type, surface, privacy, items, actions, overlays. */
import type { PageType } from '../types';
import type { ExtractedItem, HookContext, SiteHooks, SurfaceMatch } from './hooks';
import { closest, evalCondition, extract, fieldValue, fieldValueFrom, idValue, matches, qs, qsa, re, type MatchContext } from './match';
import type { DefAction, LayoutId, SiteDefinition } from './types';

/** What the adapter needs from the page. Passed explicitly so fixtures can run without a live window. */
export interface PageEnv {
  doc: Document;
  /** `location.pathname` */
  path: string;
  /** Viewport width in CSS px (`innerWidth`). */
  width: number;
}

export interface PageMatch {
  layout: LayoutId;
  pageType: PageType;
  surface: SurfaceMatch | null;
  private: boolean;
}

export interface ItemMatch extends ExtractedItem {
  el: Element;
}

/** Default breakpoint when a definition has no layouts (fixtures.md: < 700 px is mobile). */
export const DEFAULT_MOBILE_MAX_WIDTH = 699;

export function hostMatches(host: string, hosts: readonly string[]): boolean {
  // "x.com." (a fully qualified name, with its closing dot) is the same site as "x.com".
  const h = host.toLowerCase().replace(/\.+$/, '');
  return hosts.some((x) => h === x || h.endsWith(`.${x}`));
}

export class Adapter {
  constructor(readonly def: SiteDefinition, readonly hooks: Partial<SiteHooks> = {}) {}

  get id(): string {
    return this.def.id;
  }

  matchesHost(host: string): boolean {
    return hostMatches(host, this.def.hosts);
  }

  /** Params kept by URL normalization on this path. */
  keepParams(path: string): string[] {
    const out: string[] = [];
    for (const k of this.def.keep_params ?? []) if (re(k.path)?.test(path)) out.push(...k.params);
    return out;
  }

  layout(width: number): LayoutId {
    for (const l of this.def.layouts ?? []) {
      if ((l.min_width === undefined || width >= l.min_width) && (l.max_width === undefined || width <= l.max_width)) return l.id;
    }
    return width <= DEFAULT_MOBILE_MAX_WIDTH ? 'mobile' : 'desktop';
  }

  private ctx(env: PageEnv, root: Element | Document = env.doc): MatchContext {
    return { root, path: env.path, layout: this.layout(env.width) };
  }

  hookCtx(env: PageEnv): HookContext {
    return { doc: env.doc, path: env.path, layout: this.layout(env.width), def: this.def, extract };
  }

  isPrivate(env: PageEnv): boolean {
    const ctx = this.ctx(env);
    if ((this.def.private_surfaces ?? []).some((c) => evalCondition(c, ctx))) return true;
    return !!this.hooks.isPrivate?.(this.hookCtx(env));
  }

  pageType(env: PageEnv): PageType {
    const ctx = this.ctx(env);
    const found = (this.def.page_types ?? []).find((p) => evalCondition(p.when, ctx));
    const t: PageType = found?.type ?? 'feed';
    return this.hooks.pageType ? this.hooks.pageType(t, this.hookCtx(env)) : t;
  }

  surface(env: PageEnv): SurfaceMatch | null {
    const ctx = this.ctx(env);
    const s = (this.def.surfaces ?? []).find((x) => evalCondition(x.when, ctx));
    const m = s ? { id: s.id, arrival: s.arrival, ...(s.sticky ? { sticky: true } : {}) } : null;
    return this.hooks.surface ? this.hooks.surface(m, this.hookCtx(env)) : m;
  }

  page(env: PageEnv): PageMatch {
    return { layout: this.layout(env.width), pageType: this.pageType(env), surface: this.surface(env), private: this.isPrivate(env) };
  }

  /** Item elements in document order. An element inside another matched element is not an item of its own. */
  itemElements(doc: Document): Element[] {
    const all = qsa(doc, this.def.items.selector);
    if (all.length < 2) return all;
    const set = new Set(all);
    return all.filter((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  /** Is `el` one of this site's item elements (ignoring nesting)? */
  isItemElement(el: Element): boolean {
    return matches(el, this.def.items.selector);
  }

  extractItem(el: Element, env: PageEnv): ItemMatch | null {
    const items = this.def.items;
    const ctx = this.ctx(env, el);
    const id = idValue(items.id, el, ctx);
    if (!id) return null;
    const f = items.fields ?? {};
    const kind = (items.kinds ?? []).find((k) => evalCondition(k.if, ctx))?.kind ?? items.default_kind ?? 'other';
    let out: ExtractedItem | null = { id, kind };
    const author = fieldValue(f.author, el, ctx);
    const { value: text, standIn } = fieldValueFrom(f.text, el, ctx);
    const media = fieldValue(f.media_type, el, ctx);
    if (author) out.author = author;
    if (text) out.text = text;
    if (text && standIn) out.text_stand_in = true;
    if (media) out.media_type = media;
    if (this.hooks.item) out = this.hooks.item(out, el, this.hookCtx(env));
    return out && out.id ? { ...out, el } : null;
  }

  extractItems(env: PageEnv): ItemMatch[] {
    const out: ItemMatch[] = [];
    for (const el of this.itemElements(env.doc)) {
      const it = this.extractItem(el, env);
      if (it) out.push(it);
    }
    return out;
  }

  /** The action a click on `target` inside `itemEl` means, first rule wins. */
  actionFor(target: Element, itemEl: Element): DefAction | null {
    for (const a of this.def.items.actions ?? []) {
      const hit = closest(target, a.selector);
      if (hit && itemEl.contains(hit)) return a.action;
    }
    return null;
  }

  overlayOpen(doc: Document): boolean {
    return (this.def.overlays ?? []).some((s) => !!qs(doc, s));
  }

  /** The path is a route that opens over the current page (overlay_paths). */
  isOverlayPath(path: string): boolean {
    return (this.def.overlay_paths ?? []).some((p) => !!re(p)?.test(path));
  }
}

/** First adapter whose hosts match. */
export function adapterFor(adapters: readonly Adapter[], host: string): Adapter | null {
  return adapters.find((a) => a.matchesHost(host)) ?? null;
}
