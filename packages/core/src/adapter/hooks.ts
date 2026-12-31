/**
 * Optional per-site logic for what `site.json` can't express (spec/site-definition.md). Hooks ship with a build
 * (they can't be updated remotely), so keep them small. A site's `hooks.ts` default-exports `Partial<SiteHooks>`.
 */
import type { Extractor, LayoutId, SiteDefinition } from './types';
import type { PageType } from '../types';

export interface ExtractedItem {
  /** platform_item_id */
  id: string;
  kind: string;
  author?: string;
  text?: string;
  /** The text is not the post's own words (an image description, say). */
  text_stand_in?: boolean;
  media_type?: string;
}

export interface SurfaceMatch {
  id: string;
  arrival: 'chosen' | 'served';
  /** URL changes within this surface (one reel → the next) continue the same visit. */
  sticky?: boolean;
}

export interface HookContext {
  doc: Document;
  path: string;
  layout: LayoutId;
  def: SiteDefinition;
  /** Run a definition-style extractor from an element (same semantics as site.json). */
  extract(x: Extractor, el: Element): string;
}

export interface SiteHooks {
  /** Adjust an extracted item, or return null to drop it. */
  item(item: ExtractedItem, el: Element, ctx: HookContext): ExtractedItem | null;
  /** Extra privacy check. Can only add privacy: it is OR'd with `private_surfaces`. */
  isPrivate(ctx: HookContext): boolean;
  /** Replace the surface `site.json` matched (or null). */
  surface(matched: SurfaceMatch | null, ctx: HookContext): SurfaceMatch | null;
  /** Replace the page type `site.json` matched. */
  pageType(matched: PageType, ctx: HookContext): PageType;
}

export type HooksMap = Record<string, Partial<SiteHooks>>;
