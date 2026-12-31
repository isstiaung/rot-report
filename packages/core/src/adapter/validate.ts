/**
 * Hand-written validator for site definitions. Mirrors spec/site-definition.schema.json exactly (a vitest test
 * checks it agrees with ajv), plus semantic checks the schema can't express: every regex compiles with the `u`
 * flag and uses no lookbehind (spec/site-definition.md "Regexes").
 *
 * Self-contained on purpose (type-only imports): scripts/definitions/*.mjs import this file directly with Node's
 * type stripping, and the IIFE stays dependency-free.
 */
import type { SiteDefinition } from './types';

export type ValidationResult = { ok: true; def: SiteDefinition } | { ok: false; errors: string[] };

export interface ValidateOptions {
  /** Regex compile + no-lookbehind checks (default true). Off = pure schema, used by the schema agreement test. */
  semantic?: boolean;
}

const KIND_ENUM = ['post', 'reply', 'quote', 'repost', 'suggested_post', 'suggested_account', 'ad', 'reel', 'story', 'video', 'link', 'job', 'comment', 'other'];
const PAGE_TYPE_ENUM = ['article', 'feed', 'reference', 'video', 'search', 'other'];
const ACTION_ENUM = ['open', 'like', 'save', 'unsave', 'skip', 'reply'];
const FROM_ENUM = ['item', 'next_sibling', 'previous_sibling', 'parent', 'document'];
const LAYOUT_ENUM = ['mobile', 'desktop'];
/** `items.id` prefix: a short lowercase namespace and a colon (`ad:`), so a fallback id can't equal a real one. */
const ID_PREFIX = /^[a-z]{1,12}:$/;

type Errs = string[];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

class V {
  errors: Errs = [];
  private semantic: boolean;
  // No parameter properties: Node's type stripping (scripts/definitions) can't run them.
  constructor(semantic: boolean) {
    this.semantic = semantic;
  }

  err(path: string, msg: string): false {
    this.errors.push(`${path || '/'}: ${msg}`);
    return false;
  }

  object(v: unknown, path: string, allowed: string[], required: string[] = []): v is Record<string, unknown> {
    if (!isObj(v)) return this.err(path, 'must be an object');
    let ok = true;
    for (const k of Object.keys(v)) if (!allowed.includes(k)) ok = this.err(`${path}/${k}`, 'unknown property');
    for (const k of required) if (!(k in v)) ok = this.err(path, `missing required property "${k}"`);
    return ok;
  }

  string(v: unknown, path: string, opts: { pattern?: RegExp; minLength?: number } = {}): boolean {
    if (typeof v !== 'string') return this.err(path, 'must be a string');
    if (opts.minLength !== undefined && v.length < opts.minLength) return this.err(path, `must have at least ${opts.minLength} character(s)`);
    if (opts.pattern && !opts.pattern.test(v)) return this.err(path, `must match ${opts.pattern.source}`);
    return true;
  }

  enumOf(v: unknown, path: string, values: string[]): boolean {
    if (typeof v !== 'string' || !values.includes(v)) return this.err(path, `must be one of ${values.join(', ')}`);
    return true;
  }

  array(v: unknown, path: string, each: (item: unknown, path: string) => boolean, minItems = 0): boolean {
    if (!Array.isArray(v)) return this.err(path, 'must be an array');
    if (v.length < minItems) return this.err(path, `must have at least ${minItems} item(s)`);
    let ok = true;
    v.forEach((item, i) => {
      if (!each(item, `${path}/${i}`)) ok = false;
    });
    return ok;
  }

  regex(v: unknown, path: string): boolean {
    if (!this.string(v, path)) return false;
    if (!this.semantic) return true;
    if (/\(\?<[=!]/.test(v as string)) return this.err(path, 'lookbehind is not allowed');
    try {
      new RegExp(v as string, 'u');
    } catch (e) {
      return this.err(path, `invalid regex: ${(e as Error).message}`);
    }
    return true;
  }

  condition = (v: unknown, path: string): boolean => {
    const keys = ['path', 'selector_exists', 'selector_absent', 'text_matches', 'attr_matches', 'closest_exists', 'any', 'all', 'not', 'layout'];
    if (!this.object(v, path, keys)) return false;
    let ok = true;
    if (Object.keys(v).length < 1) ok = this.err(path, 'must have at least 1 property');
    if ('path' in v && !this.regex(v.path, `${path}/path`)) ok = false;
    if ('selector_exists' in v && !this.string(v.selector_exists, `${path}/selector_exists`)) ok = false;
    if ('selector_absent' in v && !this.string(v.selector_absent, `${path}/selector_absent`)) ok = false;
    if ('closest_exists' in v && !this.string(v.closest_exists, `${path}/closest_exists`)) ok = false;
    if ('text_matches' in v) {
      const t = v.text_matches;
      const p = `${path}/text_matches`;
      if (!this.object(t, p, ['selector', 'regex'], ['regex'])) ok = false;
      else {
        if ('selector' in t && !this.string(t.selector, `${p}/selector`)) ok = false;
        if ('regex' in t && !this.regex(t.regex, `${p}/regex`)) ok = false;
      }
    }
    if ('attr_matches' in v) {
      const t = v.attr_matches;
      const p = `${path}/attr_matches`;
      if (!this.object(t, p, ['selector', 'attr', 'regex'], ['attr', 'regex'])) ok = false;
      else {
        if ('selector' in t && !this.string(t.selector, `${p}/selector`)) ok = false;
        if ('attr' in t && !this.string(t.attr, `${p}/attr`)) ok = false;
        if ('regex' in t && !this.regex(t.regex, `${p}/regex`)) ok = false;
      }
    }
    if ('any' in v && !this.array(v.any, `${path}/any`, this.condition)) ok = false;
    if ('all' in v && !this.array(v.all, `${path}/all`, this.condition)) ok = false;
    if ('not' in v && !this.condition(v.not, `${path}/not`)) ok = false;
    if ('layout' in v && !this.enumOf(v.layout, `${path}/layout`, LAYOUT_ENUM)) ok = false;
    return ok;
  };

  extractor = (v: unknown, path: string, idKeys = false): boolean => {
    const keys = ['from', 'selector', 'closest', 'attr', 'text', 'regex'];
    if (!this.object(v, path, idKeys ? [...keys, 'if', 'prefix'] : [...keys, 'stand_in'])) return false;
    let ok = true;
    if ('if' in v && !this.condition(v.if, `${path}/if`)) ok = false;
    if ('prefix' in v && !this.string(v.prefix, `${path}/prefix`, { pattern: ID_PREFIX })) ok = false;
    if ('from' in v && !this.enumOf(v.from, `${path}/from`, FROM_ENUM)) ok = false;
    if ('selector' in v && !this.string(v.selector, `${path}/selector`)) ok = false;
    if ('closest' in v && !this.string(v.closest, `${path}/closest`)) ok = false;
    if ('attr' in v && !this.string(v.attr, `${path}/attr`)) ok = false;
    if ('text' in v && v.text !== true) ok = this.err(`${path}/text`, 'must be true');
    if ('regex' in v && !this.regex(v.regex, `${path}/regex`)) ok = false;
    if ('stand_in' in v && v.stand_in !== true) ok = this.err(`${path}/stand_in`, 'must be true');
    return ok;
  };

  /** `items.id`: an id extractor (extractor + `if` + `prefix`) or `{ first_of: [id extractor, …] }`. */
  idValue = (v: unknown, path: string): boolean => {
    if (isObj(v) && 'first_of' in v) {
      if (!this.object(v, path, ['first_of'], ['first_of'])) return false;
      const list = v.first_of;
      if (Array.isArray(list) && list.length === 0) return this.err(`${path}/first_of`, 'must NOT have fewer than 1 items');
      return this.array(list, `${path}/first_of`, (x, p) => this.extractor(x, p, true));
    }
    return this.extractor(v, path, true);
  };

  fieldValue = (v: unknown, path: string): boolean => {
    // oneOf: extractor | constant list | { first_of: extractor[] }. An array is never an extractor, and first_of is
    // not an extractor property, so exactly one branch can match.
    if (Array.isArray(v)) {
      return this.array(v, path, (item, p) => {
        if (!this.object(item, p, ['if', 'value'], ['if', 'value'])) return false;
        let ok = true;
        if ('if' in item && !this.condition(item.if, `${p}/if`)) ok = false;
        if ('value' in item && !this.string(item.value, `${p}/value`)) ok = false;
        return ok;
      });
    }
    if (v !== null && typeof v === 'object' && 'first_of' in (v as object)) {
      if (!this.object(v, path, ['first_of'], ['first_of'])) return false;
      const list = (v as { first_of: unknown }).first_of;
      if (Array.isArray(list) && list.length === 0) return this.err(`${path}/first_of`, "must NOT have fewer than 1 items");
      return this.array(list, `${path}/first_of`, (x, p) => this.extractor(x, p));
    }
    return this.extractor(v, path);
  };
}

/** Validate an unknown value as a site definition. */
export function validateDefinition(input: unknown, opts: ValidateOptions = {}): ValidationResult {
  const v = new V(opts.semantic !== false);
  const top = ['$schema', 'id', 'name', 'version', 'min_core', 'hosts', 'keep_params', 'layouts', 'page_types', 'surfaces', 'private_surfaces', 'items', 'overlays', 'overlay_paths'];
  if (v.object(input, '', top, ['id', 'name', 'version', 'min_core', 'hosts', 'items'])) {
    const d = input as Record<string, unknown>;
    if ('$schema' in d) v.string(d.$schema, '/$schema');
    if ('id' in d) v.string(d.id, '/id', { pattern: /^[a-z0-9_]+$/ });
    if ('name' in d) v.string(d.name, '/name', { minLength: 1 });
    if ('version' in d) v.string(d.version, '/version', { pattern: /^\d{4}\.\d{2}\.\d{2}-\d+$/ });
    if ('min_core' in d) v.string(d.min_core, '/min_core', { pattern: /^\d+\.\d+\.\d+$/ });
    if ('hosts' in d) v.array(d.hosts, '/hosts', (h, p) => v.string(h, p, { pattern: /^[a-z0-9.-]+$/ }), 1);
    if ('keep_params' in d)
      v.array(d.keep_params, '/keep_params', (k, p) => {
        if (!v.object(k, p, ['path', 'params'], ['path', 'params'])) return false;
        let ok = true;
        if ('path' in k && !v.regex(k.path, `${p}/path`)) ok = false;
        if ('params' in k && !v.array(k.params, `${p}/params`, (s, pp) => v.string(s, pp))) ok = false;
        return ok;
      });
    if ('layouts' in d)
      v.array(d.layouts, '/layouts', (l, p) => {
        if (!v.object(l, p, ['id', 'min_width', 'max_width'], ['id'])) return false;
        let ok = true;
        if ('id' in l && !v.enumOf(l.id, `${p}/id`, LAYOUT_ENUM)) ok = false;
        for (const k of ['min_width', 'max_width'] as const) {
          if (k in l && !(Number.isInteger(l[k]) && (l[k] as number) >= 0)) ok = v.err(`${p}/${k}`, 'must be an integer ≥ 0');
        }
        return ok;
      });
    if ('page_types' in d)
      v.array(d.page_types, '/page_types', (pt, p) => {
        if (!v.object(pt, p, ['when', 'type'], ['when', 'type'])) return false;
        let ok = true;
        if ('when' in pt && !v.condition(pt.when, `${p}/when`)) ok = false;
        if ('type' in pt && !v.enumOf(pt.type, `${p}/type`, PAGE_TYPE_ENUM)) ok = false;
        return ok;
      });
    if ('surfaces' in d)
      v.array(d.surfaces, '/surfaces', (s, p) => {
        if (!v.object(s, p, ['id', 'arrival', 'when', 'sticky'], ['id', 'arrival', 'when'])) return false;
        let ok = true;
        if ('id' in s && !v.string(s.id, `${p}/id`, { pattern: /^[a-z0-9_]+:[a-z0-9_]+$/ })) ok = false;
        if ('arrival' in s && !v.enumOf(s.arrival, `${p}/arrival`, ['chosen', 'served'])) ok = false;
        if ('when' in s && !v.condition(s.when, `${p}/when`)) ok = false;
        if ('sticky' in s && typeof s.sticky !== 'boolean') ok = v.err(`${p}/sticky`, 'must be boolean');
        return ok;
      });
    if ('private_surfaces' in d) v.array(d.private_surfaces, '/private_surfaces', v.condition);
    if ('overlays' in d) v.array(d.overlays, '/overlays', (s, p) => v.string(s, p));
    if ('overlay_paths' in d)
      v.array(d.overlay_paths, '/overlay_paths', (s, p) => {
        if (!v.string(s, p)) return false;
        try {
          new RegExp(s as string, 'u');
          return true;
        } catch {
          return v.err(p, 'must be a valid regex');
        }
      });
    if ('items' in d) {
      const it = d.items;
      if (v.object(it, '/items', ['selector', 'id', 'fields', 'kinds', 'default_kind', 'actions'], ['selector', 'id'])) {
        if ('selector' in it) v.string(it.selector, '/items/selector', { minLength: 1 });
        if ('id' in it) v.idValue(it.id, '/items/id');
        if ('fields' in it && v.object(it.fields, '/items/fields', ['author', 'text', 'media_type'])) {
          const f = it.fields as Record<string, unknown>;
          for (const k of ['author', 'text', 'media_type']) if (k in f) v.fieldValue(f[k], `/items/fields/${k}`);
        }
        if ('kinds' in it)
          v.array(it.kinds, '/items/kinds', (k, p) => {
            if (!v.object(k, p, ['if', 'kind'], ['if', 'kind'])) return false;
            let ok = true;
            if ('if' in k && !v.condition(k.if, `${p}/if`)) ok = false;
            if ('kind' in k && !v.enumOf(k.kind, `${p}/kind`, KIND_ENUM)) ok = false;
            return ok;
          });
        if ('default_kind' in it) v.enumOf(it.default_kind, '/items/default_kind', KIND_ENUM);
        if ('actions' in it)
          v.array(it.actions, '/items/actions', (a, p) => {
            if (!v.object(a, p, ['selector', 'action'], ['selector', 'action'])) return false;
            let ok = true;
            if ('selector' in a && !v.string(a.selector, `${p}/selector`)) ok = false;
            if ('action' in a && !v.enumOf(a.action, `${p}/action`, ACTION_ENUM)) ok = false;
            return ok;
          });
      }
    }
  }
  return v.errors.length ? { ok: false, errors: v.errors } : { ok: true, def: input as SiteDefinition };
}
