import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { evalCondition, extract, fieldValue } from '../src/adapter/match';
import { Adapter, hostMatches } from '../src/adapter/runtime';
import type { SiteDefinition } from '../src/adapter/types';
import { validateDefinition } from '../src/adapter/validate';
import { DEFINITIONS_PUBLIC_KEY } from '../src/definitions-public-key';
import { TEST_DEF } from './helpers/page';

const root = join(import.meta.dirname, '../../..');
const schema = JSON.parse(readFileSync(join(root, 'spec/site-definition.schema.json'), 'utf8'));
const shipped = ['x', 'instagram', 'hn'].map((id) => JSON.parse(readFileSync(join(root, 'sites', id, 'site.json'), 'utf8')) as SiteDefinition);

function mutate(f: (d: Record<string, any>) => void): unknown {
  const d = structuredClone(shipped[0]) as Record<string, any>;
  f(d);
  return d;
}

const INVALID: Array<[string, unknown]> = [
  ['not an object', []],
  ['missing id', mutate((d) => delete d.id)],
  ['missing items', mutate((d) => delete d.items)],
  ['bad id pattern', mutate((d) => (d.id = 'X'))],
  ['empty name', mutate((d) => (d.name = ''))],
  ['bad version', mutate((d) => (d.version = '2026-12-17'))],
  ['bad min_core', mutate((d) => (d.min_core = '1.0'))],
  ['empty hosts', mutate((d) => (d.hosts = []))],
  ['bad host', mutate((d) => (d.hosts = ['X.com']))],
  ['unknown top key', mutate((d) => (d.extra = 1))],
  ['keep_params missing params', mutate((d) => (d.keep_params = [{ path: '^/' }]))],
  ['layout bad id', mutate((d) => (d.layouts = [{ id: 'tablet' }]))],
  ['layout negative width', mutate((d) => (d.layouts = [{ id: 'mobile', max_width: -1 }]))],
  ['layout float width', mutate((d) => (d.layouts = [{ id: 'mobile', max_width: 1.5 }]))],
  ['page type enum', mutate((d) => (d.page_types = [{ when: { path: '^/' }, type: 'blog' }]))],
  ['surface id pattern', mutate((d) => (d.surfaces = [{ id: 'for_you', arrival: 'served', when: { path: '^/' } }]))],
  ['surface arrival enum', mutate((d) => (d.surfaces = [{ id: 'x:a', arrival: 'unknown', when: { path: '^/' } }]))],
  ['empty condition', mutate((d) => (d.private_surfaces = [{}]))],
  ['unknown condition key', mutate((d) => (d.private_surfaces = [{ url: '^/' }]))],
  ['text_matches without regex', mutate((d) => (d.private_surfaces = [{ text_matches: { selector: 'a' } }]))],
  ['attr_matches without attr', mutate((d) => (d.private_surfaces = [{ attr_matches: { regex: 'a' } }]))],
  ['nested bad condition', mutate((d) => (d.private_surfaces = [{ any: [{ not: { layout: 'tv' } }] }]))],
  ['items selector empty', mutate((d) => (d.items.selector = ''))],
  ['extractor text false', mutate((d) => (d.items.id = { selector: 'a', text: false }))],
  ['extractor bad from', mutate((d) => (d.items.id = { from: 'sibling' }))],
  ['extractor unknown key', mutate((d) => (d.items.id = { selector: 'a', first: true }))],
  ['field constant missing value', mutate((d) => (d.items.fields.media_type = [{ if: { selector_exists: 'video' } }]))],
  ['unknown field', mutate((d) => (d.items.fields.title = { selector: 'h1' }))],
  ['kind enum', mutate((d) => (d.items.kinds = [{ if: { selector_exists: 'a' }, kind: 'tweet' }]))],
  ['default kind enum', mutate((d) => (d.items.default_kind = 'tweet'))],
  ['action enum', mutate((d) => (d.items.actions = [{ selector: 'a', action: 'share' }]))],
  ['overlays not strings', mutate((d) => (d.overlays = [1]))],
];

describe('validator agrees with the JSON Schema', () => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const check = ajv.compile(schema);
  it('accepts every shipped site and the test site', () => {
    for (const d of [...shipped, TEST_DEF]) {
      expect(check(d), JSON.stringify(check.errors)).toBe(true);
      const v = validateDefinition(d);
      expect(v.ok ? [] : v.errors).toEqual([]);
    }
  });
  for (const [name, sample] of INVALID) {
    it(`rejects: ${name}`, () => {
      expect(check(sample)).toBe(false);
      expect(validateDefinition(sample, { semantic: false }).ok).toBe(false);
    });
  }
  it('semantic checks: regexes must compile with u and not use lookbehind', () => {
    const lb = mutate((d) => (d.private_surfaces = [{ path: '(?<=a)b' }]));
    const broken = mutate((d) => (d.items.id = { attr: 'href', regex: '([' }));
    expect(check(lb)).toBe(true);
    expect(validateDefinition(lb).ok).toBe(false);
    expect(validateDefinition(lb, { semantic: false }).ok).toBe(true);
    expect(validateDefinition(broken).ok).toBe(false);
  });
});

describe('conditions and extractors', () => {
  const win = new Window({ url: 'https://example.com/a/b' });
  const doc = win.document as unknown as Document;
  doc.body.innerHTML = `
    <div id="prev"><span class="who">before</span></div>
    <div id="item" class="cell big" data-x="42"><a href="/u/alice?ref=1">Alice</a><span class="t">  Hello
      world </span><span class="lbl">Ad</span></div>
    <div id="next"><a class="author" href="user?id=bob">bob</a></div>`;
  const item = doc.getElementById('item')!;
  const ctx = { root: item, path: '/a/b', layout: 'desktop' as const };

  it('evaluates every condition kind', () => {
    expect(evalCondition({ path: '^/a/' }, ctx)).toBe(true);
    expect(evalCondition({ path: '^/b' }, ctx)).toBe(false);
    expect(evalCondition({ layout: 'mobile' }, ctx)).toBe(false);
    expect(evalCondition({ selector_exists: '.t' }, ctx)).toBe(true);
    expect(evalCondition({ selector_absent: '.t' }, ctx)).toBe(false);
    expect(evalCondition({ text_matches: { selector: 'span', regex: '^Ad$' } }, ctx)).toBe(true);
    expect(evalCondition({ text_matches: { regex: 'Hello world' } }, ctx)).toBe(true); // no selector = the item itself
    expect(evalCondition({ attr_matches: { attr: 'class', regex: '\\bbig\\b' } }, ctx)).toBe(true);
    expect(evalCondition({ attr_matches: { selector: 'a', attr: 'href', regex: '^/u/' } }, ctx)).toBe(true);
    expect(evalCondition({ any: [{ path: '^/z' }, { selector_exists: 'a' }] }, ctx)).toBe(true);
    expect(evalCondition({ all: [{ path: '^/z' }, { selector_exists: 'a' }] }, ctx)).toBe(false);
    expect(evalCondition({ not: { selector_exists: 'video' } }, ctx)).toBe(true);
    expect(evalCondition({ path: '^/a', selector_exists: 'video' }, ctx)).toBe(false); // all keys must hold
    expect(evalCondition({ selector_exists: ':::bad' }, ctx)).toBe(false); // invalid selectors never throw
  });

  it('runs extractors (from, selector, closest, attr, text, regex)', () => {
    expect(extract({ attr: 'data-x' }, item)).toBe('42');
    expect(extract({ selector: '.t', text: true }, item)).toBe('Hello world');
    expect(extract({ selector: 'a', attr: 'href', regex: '/u/(\\w+)' }, item)).toBe('alice');
    expect(extract({ selector: 'a', attr: 'href', regex: '/u/\\w+' }, item)).toBe('/u/alice');
    expect(extract({ selector: 'a', attr: 'href', regex: '^nomatch' }, item)).toBe('');
    expect(extract({ from: 'next_sibling', selector: '.author', attr: 'href', regex: 'id=(\\w+)' }, item)).toBe('bob');
    expect(extract({ from: 'previous_sibling', selector: '.who', text: true }, item)).toBe('before');
    expect(extract({ from: 'parent', attr: 'id' }, item)).toBe('');
    expect(extract({ from: 'document', selector: '#next a', text: true }, item)).toBe('bob');
    expect(extract({ selector: '.t', closest: 'div', attr: 'id' }, item)).toBe('item');
    expect(extract({ selector: '.missing', text: true }, item)).toBe('');
    expect(fieldValue([{ if: { selector_exists: 'video' }, value: 'video' }, { if: { selector_exists: 'a' }, value: 'link' }], item, ctx)).toBe('link');
  });
});

describe('Adapter', () => {
  const win = new Window({ url: 'https://feed.example.com/' });
  const doc = win.document as unknown as Document;
  const a = new Adapter(TEST_DEF);

  it('host matching includes subdomains only on a dot boundary', () => {
    expect(hostMatches('feed.example.com', ['example.com'])).toBe(true);
    expect(hostMatches('badexample.com', ['example.com'])).toBe(false);
    expect(a.matchesHost('m.feed.example.com')).toBe(true);
  });

  it('layouts, keep_params, page types and surfaces', () => {
    expect(a.layout(699)).toBe('mobile');
    expect(a.layout(700)).toBe('desktop');
    expect(new Adapter({ ...TEST_DEF, layouts: [] }).layout(500)).toBe('mobile');
    expect(a.keepParams('/search')).toEqual(['q']);
    expect(a.keepParams('/')).toEqual([]);
    doc.body.innerHTML = '';
    expect(a.page({ doc, path: '/search', width: 800 })).toMatchObject({ pageType: 'search', surface: null, private: false });
    expect(a.page({ doc, path: '/', width: 800 }).surface).toEqual({ id: 'feedsite:for_you', arrival: 'served' });
    expect(a.isPrivate({ doc, path: '/dm/1', width: 800 })).toBe(true);
  });

  it('extracts items; nested matches are not items of their own; empty id = not an item', () => {
    doc.body.innerHTML = `<div class="cell"><a class="permalink" href="/p/one">x</a><span class="author">ann</span><div class="cell"><a class="permalink" href="/p/inner">y</a></div><img></div><div class="cell"><span class="author">no id</span></div>`;
    const items = a.extractItems({ doc, path: '/', width: 800 });
    expect(items.map(({ el: _e, ...r }) => r)).toEqual([{ id: 'one', kind: 'post', author: 'ann', media_type: 'image' }]);
  });

  it('hooks can adjust or drop items and only add privacy', () => {
    doc.body.innerHTML = `<div class="cell"><a class="permalink" href="/p/one">x</a></div><div class="cell"><a class="permalink" href="/p/two">x</a></div>`;
    const h = new Adapter(TEST_DEF, {
      item: (it) => (it.id === 'two' ? null : { ...it, author: 'hooked' }),
      isPrivate: (c) => c.path === '/secret',
    });
    expect(h.extractItems({ doc, path: '/', width: 800 }).map((i) => [i.id, i.author])).toEqual([['one', 'hooked']]);
    expect(h.isPrivate({ doc, path: '/secret', width: 800 })).toBe(true);
    expect(h.isPrivate({ doc, path: '/dm', width: 800 })).toBe(true);
  });

  it('actions: first rule whose match is inside the item', () => {
    doc.body.innerHTML = `<div class="cell"><a class="permalink" href="/p/one"><b>x</b></a><button class="like"><i>♥</i></button></div>`;
    const el = doc.querySelector('.cell')!;
    expect(a.actionFor(el.querySelector('i')!, el)).toBe('like');
    expect(a.actionFor(el.querySelector('b')!, el)).toBe('open');
    expect(a.actionFor(el, el)).toBeNull();
  });
});

describe('bundled public key', () => {
  it('the generated constant matches sites/definitions-public-key.txt', () => {
    expect(DEFINITIONS_PUBLIC_KEY).toBe(readFileSync(join(root, 'sites/definitions-public-key.txt'), 'utf8').trim());
  });
});
