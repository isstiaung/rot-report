/** `site.json` shape (spec/site-definition.md, spec/site-definition.schema.json). */

export type LayoutId = 'mobile' | 'desktop';
export type DefPageType = 'article' | 'feed' | 'reference' | 'video' | 'search' | 'other';
export type Kind =
  | 'post' | 'reply' | 'quote' | 'repost' | 'suggested_post' | 'suggested_account' | 'ad'
  | 'reel' | 'story' | 'video' | 'link' | 'job' | 'comment' | 'other';
/**
 * `save` and `unsave` name a site's own bookmark button (`unsave`: on a post that is already saved, core 0.1.10).
 * Definitions may still carry them, and a click on such a button is not taken for opening the post, but saves are no
 * longer recorded: the collector does nothing else with either.
 */
export type DefAction = 'open' | 'like' | 'save' | 'unsave' | 'skip' | 'reply';

export const KINDS: readonly Kind[] = [
  'post', 'reply', 'quote', 'repost', 'suggested_post', 'suggested_account', 'ad',
  'reel', 'story', 'video', 'link', 'job', 'comment', 'other',
];

/** kinds.md: these are always `served`, whatever the surface. */
export const SERVED_KINDS: ReadonlySet<string> = new Set(['repost', 'suggested_post', 'suggested_account', 'ad']);

export interface Condition {
  path?: string;
  selector_exists?: string;
  selector_absent?: string;
  text_matches?: { selector?: string; regex: string };
  attr_matches?: { selector?: string; attr: string; regex: string };
  /** The root itself (the item element, or `<html>` on the page) or one of its ancestors matches this selector. */
  closest_exists?: string;
  any?: Condition[];
  all?: Condition[];
  not?: Condition;
  layout?: LayoutId;
}

export interface Extractor {
  from?: 'item' | 'next_sibling' | 'previous_sibling' | 'parent' | 'document';
  selector?: string;
  closest?: string;
  attr?: string;
  text?: true;
  regex?: string;
  /**
   * In `items.fields.text`: what this finds is not the post's own words but something standing in for them (an image
   * description). The item is then recorded with `text_stand_in` (core 0.1.17).
   */
  stand_in?: true;
}

export type ConstantList = Array<{ if: Condition; value: string }>;
/** Several extractors; the first non-empty result wins. */
export interface FirstOf {
  first_of: Extractor[];
}
export type FieldValue = Extractor | ConstantList | FirstOf;

/** An `items.id` extractor: may be gated by a condition on the item and namespaced with a prefix (core 0.1.9). */
export interface IdExtractor extends Extractor {
  /** Only tried when this holds for the item (same context as `kinds`). */
  if?: Condition;
  /** Put before a non-empty result, e.g. `ad:` → `ad:brandname`. Lowercase letters then `:`. */
  prefix?: string;
}
/** `items.id`: one extractor, or several where the first non-empty result wins. */
export type IdValue = IdExtractor | { first_of: IdExtractor[] };

export interface SiteDefinition {
  $schema?: string;
  id: string;
  name: string;
  version: string;
  min_core: string;
  hosts: string[];
  keep_params?: Array<{ path: string; params: string[] }>;
  layouts?: Array<{ id: LayoutId; min_width?: number; max_width?: number }>;
  page_types?: Array<{ when: Condition; type: DefPageType }>;
  surfaces?: Array<{ id: string; arrival: 'chosen' | 'served'; when: Condition; sticky?: boolean }>;
  private_surfaces?: Condition[];
  items: {
    selector: string;
    id: IdValue;
    fields?: { author?: FieldValue; text?: FieldValue; media_type?: FieldValue };
    kinds?: Array<{ if: Condition; kind: Kind }>;
    default_kind?: Kind;
    actions?: Array<{ selector: string; action: DefAction }>;
  };
  overlays?: string[];
  /** Path regexes of routes that open on top of the current page (X's photo viewer): the visit continues. */
  overlay_paths?: string[];
}
