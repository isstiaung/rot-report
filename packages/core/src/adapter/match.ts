/** Conditions and extractors (spec/site-definition.md). Pure DOM reads; nothing here mutates the page. */
import type { Condition, ConstantList, Extractor, FieldValue, IdExtractor, IdValue, LayoutId } from './types';

const regexCache = new Map<string, RegExp | null>();

/** Compiled with `u` (spec); invalid patterns never match. */
export function re(source: string): RegExp | null {
  let r = regexCache.get(source);
  if (r === undefined) {
    try {
      r = new RegExp(source, 'u');
    } catch {
      r = null;
    }
    regexCache.set(source, r);
  }
  return r;
}

/** Selector helpers that never throw (an invalid selector simply matches nothing). */
export function qs(root: ParentNode, sel: string): Element | null {
  try {
    return root.querySelector(sel);
  } catch {
    return null;
  }
}

export function qsa(root: ParentNode, sel: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(sel));
  } catch {
    return [];
  }
}

export function matches(el: Element, sel: string): boolean {
  try {
    return el.matches(sel);
  } catch {
    return false;
  }
}

export function closest(el: Element, sel: string): Element | null {
  try {
    return el.closest(sel);
  } catch {
    return null;
  }
}

export function cleanText(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Where conditions are evaluated: an item element, or the page (document). */
export interface MatchContext {
  /** Item element, or the document for page-level conditions. */
  root: Element | Document;
  /** `location.pathname`. */
  path: string;
  layout: LayoutId;
}

function scopeEls(root: Element | Document, selector: string | undefined): Element[] {
  if (selector === undefined) {
    const el = root.nodeType === 9 ? (root as Document).documentElement : (root as Element);
    return el ? [el] : [];
  }
  return qsa(root, selector);
}

export function evalCondition(c: Condition, ctx: MatchContext): boolean {
  if (c.path !== undefined) {
    const r = re(c.path);
    if (!r || !r.test(ctx.path)) return false;
  }
  if (c.layout !== undefined && c.layout !== ctx.layout) return false;
  if (c.selector_exists !== undefined && !qs(ctx.root, c.selector_exists)) return false;
  if (c.selector_absent !== undefined && qs(ctx.root, c.selector_absent)) return false;
  if (c.text_matches) {
    const r = re(c.text_matches.regex);
    if (!r || !scopeEls(ctx.root, c.text_matches.selector).some((el) => r.test(cleanText(el.textContent)))) return false;
  }
  if (c.attr_matches) {
    const { attr, regex, selector } = c.attr_matches;
    const r = re(regex);
    if (!r || !scopeEls(ctx.root, selector).some((el) => {
      const v = el.getAttribute(attr);
      return v !== null && r.test(v);
    })) return false;
  }
  if (c.closest_exists !== undefined) {
    const el = ctx.root.nodeType === 9 ? (ctx.root as Document).documentElement : (ctx.root as Element);
    if (!el || !closest(el, c.closest_exists)) return false;
  }
  if (c.any && !c.any.some((x) => evalCondition(x, ctx))) return false;
  if (c.all && !c.all.every((x) => evalCondition(x, ctx))) return false;
  if (c.not && evalCondition(c.not, ctx)) return false;
  return true;
}

function nextEl(el: Element): Element | null {
  return el.nextElementSibling;
}

/** Run an extractor from an item element. Returns '' when anything is missing. */
export function extract(x: Extractor, item: Element): string {
  let start: Element | null = item;
  switch (x.from) {
    case 'next_sibling': start = nextEl(item); break;
    case 'previous_sibling': start = item.previousElementSibling; break;
    case 'parent': start = item.parentElement; break;
    case 'document': start = item.ownerDocument?.documentElement ?? null; break;
    default: break;
  }
  if (!start) return '';
  let el: Element | null = start;
  if (x.selector !== undefined) {
    el = x.from === 'document' ? qs(item.ownerDocument as Document, x.selector) : qs(start, x.selector);
  }
  if (el && x.closest !== undefined) el = closest(el, x.closest);
  if (!el) return '';
  let value: string;
  if (x.attr !== undefined) value = el.getAttribute(x.attr) ?? '';
  else if (x.text) value = cleanText(el.textContent);
  else value = cleanText(el.textContent);
  if (x.regex !== undefined) {
    const r = re(x.regex);
    const m = r ? r.exec(value) : null;
    if (!m) return '';
    value = m.length > 1 ? (m[1] ?? '') : m[0];
  }
  return value.trim();
}

export function isConstantList(f: FieldValue): f is ConstantList {
  return Array.isArray(f);
}

export function fieldValue(f: FieldValue | undefined, item: Element, ctx: MatchContext): string {
  if (!f) return '';
  if (isConstantList(f)) {
    for (const c of f) if (evalCondition(c.if, ctx)) return c.value;
    return '';
  }
  if ('first_of' in f) {
    for (const x of f.first_of) {
      const v = extract(x, item);
      if (v) return v;
    }
    return '';
  }
  return extract(f, item);
}

/** `fieldValue`, and whether the extractor that gave the value is marked `stand_in`. */
export function fieldValueFrom(f: FieldValue | undefined, item: Element, ctx: MatchContext): { value: string; standIn: boolean } {
  if (f && !isConstantList(f)) {
    for (const x of 'first_of' in f ? f.first_of : [f]) {
      const v = extract(x, item);
      if (v) return { value: v, standIn: x.stand_in === true };
    }
    return { value: '', standIn: false };
  }
  return { value: fieldValue(f, item, ctx), standIn: false };
}

/** One `items.id` extractor: skipped (empty) unless its `if` holds; a non-empty result gets its `prefix`. */
export function extractId(x: IdExtractor, item: Element, ctx: MatchContext): string {
  if (x.if && !evalCondition(x.if, ctx)) return '';
  const v = extract(x, item);
  return v && x.prefix ? `${x.prefix}${v}` : v;
}

/** `items.id`: an extractor, or `first_of` several (first non-empty wins). Empty → not an item. */
export function idValue(v: IdValue, item: Element, ctx: MatchContext): string {
  if ('first_of' in v) {
    for (const x of v.first_of) {
      const id = extractId(x, item, ctx);
      if (id) return id;
    }
    return '';
  }
  return extractId(v, item, ctx);
}
