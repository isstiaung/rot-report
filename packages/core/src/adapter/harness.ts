/**
 * Shared fixture harness for `sites/<id>/site.test.ts` (spec/fixtures.md). Test-only: uses node:fs, happy-dom
 * and vitest, so it is exported as `@rot-report/core/harness` and never bundled into the collector.
 *
 *   // sites/<id>/site.test.ts
 *   import { siteFixtureSuite } from '@rot-report/core/harness';
 *   import def from './site.json';
 *   siteFixtureSuite(import.meta.dirname, def);
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { createCollector } from '../collector';
import type { CaptureRecord } from '../types';
import type { ExtractedItem, SiteHooks } from './hooks';
import { Adapter } from './runtime';
import type { DefAction, SiteDefinition } from './types';
import { validateDefinition } from './validate';

export interface FixtureHeader {
  url: string;
  width: number;
  height: number;
  dpr: number;
  captured?: string;
  scrubbed?: boolean;
}

export interface ExpectedItem {
  platform_item_id?: string;
  kind?: string;
  author?: string;
  text_prefix?: string;
  /** The whole extracted text, exactly ('' = none). */
  text?: string;
  /** Whether the text is a stand-in (an image description) and not the post's own words. */
  text_stand_in?: boolean;
  media_type?: string;
}

/** What a click on an element must mean (spec/fixtures.md `clicks`). */
export interface ExpectedClick {
  /** The clicked element(s): every match, inside `item` when that is given, is checked; there must be at least one. */
  selector: string;
  /** `platform_item_id` of the item the click must belong to. */
  item?: string;
  /** The action the item's `actions` rules give it; `null` for none. */
  action: DefAction | null;
}

export interface FixtureExpected {
  layout?: 'mobile' | 'desktop';
  surface?: string | null;
  page_type?: string;
  private?: boolean;
  items?: ExpectedItem[];
  min_items?: number;
  clicks?: ExpectedClick[];
}

export interface FixtureResult {
  layout: 'mobile' | 'desktop';
  surface: string | null;
  page_type: string;
  private: boolean;
  items: ExtractedItem[];
}

export interface Fixture {
  name: string;
  htmlPath: string;
  expectedPath: string;
}

/** `<!-- fixture url=… viewport=WxH dpr=n captured=… scrubbed=… -->` on the first line. */
export function parseFixtureHeader(html: string): FixtureHeader {
  const m = /^\s*<!--\s*fixture\s+([^>]*?)-->/.exec(html);
  if (!m) throw new Error('fixture is missing its header comment (spec/fixtures.md)');
  const kv: Record<string, string> = {};
  for (const part of (m[1] ?? '').trim().split(/\s+/)) {
    const i = part.indexOf('=');
    if (i > 0) kv[part.slice(0, i)] = part.slice(i + 1);
  }
  const vp = /^(\d+)x(\d+)$/.exec(kv.viewport ?? '');
  if (!kv.url || !vp) throw new Error('fixture header needs url= and viewport=WxH');
  return {
    url: kv.url,
    width: Number(vp[1]),
    height: Number(vp[2]),
    dpr: Number(kv.dpr ?? 1),
    captured: kv.captured,
    scrubbed: kv.scrubbed === undefined ? undefined : kv.scrubbed === 'true',
  };
}

/**
 * Committed fixtures live in `fixtures/`; captures of logged-in pages (X, Instagram) live in
 * `fixtures/local/`, which is gitignored: they still run here, but never reach the repo.
 */
export function listFixtures(siteDir: string): Fixture[] {
  const list = (dir: string, prefix: string): Fixture[] =>
    !existsSync(dir)
      ? []
      : readdirSync(dir)
          .filter((f) => /^(desktop|mobile)-.+\.html$/.test(f))
          .sort()
          .map((f) => ({ name: prefix + f.replace(/\.html$/, ''), htmlPath: join(dir, f), expectedPath: join(dir, f.replace(/\.html$/, '.expected.json')) }));
  const dir = join(siteDir, 'fixtures');
  return [...list(dir, ''), ...list(join(dir, 'local'), 'local/')];
}

function newWindow(h: FixtureHeader): Window {
  return new Window({
    url: h.url,
    width: h.width,
    height: h.height,
    settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true, disableIframePageLoading: true, navigation: { disableMainFrameNavigation: true, disableChildFrameNavigation: true, disableChildPageNavigation: true } },
  });
}

/** Run a definition's adapter over one fixture page. */
export function runFixture(def: SiteDefinition, hooks: Partial<SiteHooks> | undefined, html: string): FixtureResult {
  const h = parseFixtureHeader(html);
  const win = newWindow(h);
  const doc = new win.DOMParser().parseFromString(html, 'text/html') as unknown as Document;
  const adapter = new Adapter(def, hooks ?? {});
  const env = { doc, path: new URL(h.url).pathname, width: h.width };
  const page = adapter.page(env);
  const items = page.private ? [] : adapter.extractItems(env).map(({ el: _el, ...rest }) => rest);
  void win.happyDOM.close();
  return { layout: page.layout, surface: page.surface?.id ?? null, page_type: page.pageType, private: page.private, items };
}

/**
 * Mismatches between what clicks in a fixture mean and its `clicks` (empty = pass). The page is parsed afresh from the
 * HTML and never changed afterwards: happy-dom can keep a stale `:has()` answer after a descendant's attribute changes.
 */
export function checkClicks(def: SiteDefinition, hooks: Partial<SiteHooks> | undefined, html: string, clicks: readonly ExpectedClick[]): string[] {
  const h = parseFixtureHeader(html);
  const win = newWindow(h);
  const doc = new win.DOMParser().parseFromString(html, 'text/html') as unknown as Document;
  const adapter = new Adapter(def, hooks ?? {});
  const items = adapter.extractItems({ doc, path: new URL(h.url).pathname, width: h.width });
  const out: string[] = [];
  for (const c of clicks) {
    const label = `click ${c.selector}${c.item ? ` in item ${c.item}` : ''}`;
    let checked = 0;
    for (const el of Array.from(doc.querySelectorAll(c.selector))) {
      const it = items.find((i) => i.el.contains(el));
      if (c.item !== undefined && it?.id !== c.item) continue;
      checked++;
      const got = it ? adapter.actionFor(el, it.el) : null;
      if (got !== c.action) out.push(`${label}: got ${got}, want ${c.action}${it ? '' : ' (the element is in no item)'}`);
    }
    if (!checked) out.push(`${label}: no such element`);
  }
  void win.happyDOM.close();
  return out;
}

/** Mismatches between a result and its `.expected.json` (empty = pass). */
export function compareFixture(r: FixtureResult, e: FixtureExpected): string[] {
  const out: string[] = [];
  if (e.layout !== undefined && r.layout !== e.layout) out.push(`layout: got ${r.layout}, want ${e.layout}`);
  if (e.surface !== undefined && r.surface !== e.surface) out.push(`surface: got ${r.surface}, want ${e.surface}`);
  if (e.page_type !== undefined && r.page_type !== e.page_type) out.push(`page_type: got ${r.page_type}, want ${e.page_type}`);
  if (e.private !== undefined && r.private !== e.private) out.push(`private: got ${r.private}, want ${e.private}`);
  if (e.private && r.items.length) out.push(`private page yielded ${r.items.length} items`);
  if (e.min_items !== undefined && r.items.length < e.min_items) out.push(`items: got ${r.items.length}, want at least ${e.min_items}`);
  const want = e.items ?? [];
  if (e.min_items === undefined && e.items && r.items.length !== want.length) out.push(`items: got ${r.items.length}, want exactly ${want.length}`);
  // Expected items must appear in document order (a subsequence when min_items lists only a few).
  let j = 0;
  for (const w of want) {
    let found = -1;
    for (let k = j; k < r.items.length; k++) {
      if (w.platform_item_id === undefined || r.items[k]?.id === w.platform_item_id) {
        found = k;
        break;
      }
    }
    if (found < 0) {
      out.push(`item ${w.platform_item_id ?? '#' + want.indexOf(w)} not found (in order)`);
      continue;
    }
    const g = r.items[found] as ExtractedItem;
    const label = `item ${g.id}`;
    if (w.kind !== undefined && g.kind !== w.kind) out.push(`${label} kind: got ${g.kind}, want ${w.kind}`);
    if (w.author !== undefined && g.author !== w.author) out.push(`${label} author: got ${g.author}, want ${w.author}`);
    if (w.media_type !== undefined && g.media_type !== w.media_type) out.push(`${label} media_type: got ${g.media_type}, want ${w.media_type}`);
    if (w.text !== undefined && (g.text ?? '') !== w.text) out.push(`${label} text: got ${JSON.stringify((g.text ?? '').slice(0, 60))}, want exactly ${JSON.stringify(w.text)}`);
    if (w.text_stand_in !== undefined && (g.text_stand_in === true) !== w.text_stand_in) out.push(`${label} text_stand_in: got ${g.text_stand_in === true}, want ${w.text_stand_in}`);
    if (w.text_prefix !== undefined && !(g.text ?? '').startsWith(w.text_prefix)) out.push(`${label} text: got ${JSON.stringify((g.text ?? '').slice(0, 60))}, want prefix ${JSON.stringify(w.text_prefix)}`);
    j = found + 1;
  }
  return out;
}

/** Load a fixture into a live happy-dom window, run the full collector, return everything it emitted. */
export async function collectFixture(def: SiteDefinition, hooks: Partial<SiteHooks> | undefined, html: string): Promise<CaptureRecord[]> {
  const h = parseFixtureHeader(html);
  const win = newWindow(h);
  win.document.write(html);
  const records: CaptureRecord[] = [];
  let t = 1_700_000_000_000;
  const c = createCollector({
    source: 'extension',
    deviceId: '01JTESTDEVICE0000000000000',
    sink: (r) => records.push(r),
    definitions: [def],
    hooks: hooks ? { [def.id]: hooks } : {},
    window: win as unknown as globalThis.Window,
    now: () => (t += 1000),
  });
  c.start();
  c.flush('test');
  c.stop();
  await win.happyDOM.close();
  return records;
}

/** Describe-block running every fixture of a site (spec/fixtures.md). */
export function siteFixtureSuite(siteDir: string, defJson: unknown, hooks?: Partial<SiteHooks>): void {
  const fixtures = listFixtures(siteDir);
  const v = validateDefinition(defJson);
  describe(`site ${String((defJson as { id?: string }).id)}`, () => {
    it('site.json is a valid definition', () => {
      expect(v.ok ? [] : v.errors).toEqual([]);
    });
    it('has desktop and mobile fixtures', () => {
      expect(fixtures.some((f) => f.name.startsWith('desktop-'))).toBe(true);
      expect(fixtures.some((f) => f.name.startsWith('mobile-'))).toBe(true);
    });
    if (!v.ok) return;
    for (const f of fixtures) {
      it(`fixture ${f.name}`, () => {
        const html = readFileSync(f.htmlPath, 'utf8');
        expect(existsSync(f.expectedPath), `${f.name}.expected.json missing`).toBe(true);
        const expected = JSON.parse(readFileSync(f.expectedPath, 'utf8')) as FixtureExpected;
        const layoutFromName = f.name.startsWith('mobile-') ? 'mobile' : 'desktop';
        const result = runFixture(v.def, hooks, html);
        expect(result.layout, 'layout from viewport must match the file name').toBe(layoutFromName);
        expect(compareFixture(result, expected)).toEqual([]);
        if (expected.clicks) expect(checkClicks(v.def, hooks, html, expected.clicks)).toEqual([]);
      });
      it(`fixture ${f.name}: collector run (private pages emit nothing)`, async () => {
        const expected = JSON.parse(readFileSync(f.expectedPath, 'utf8')) as FixtureExpected;
        const records = await collectFixture(v.def, hooks, readFileSync(f.htmlPath, 'utf8'));
        if (expected.private) {
          expect(records).toEqual([]);
          return;
        }
        const visit = records.find((r) => r.type === 'visit');
        expect(visit).toBeDefined();
        if (expected.surface !== undefined) expect(visit && 'surface' in visit ? visit.surface ?? null : null).toBe(expected.surface);
      });
    }
  });
}
