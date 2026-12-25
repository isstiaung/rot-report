import { Window } from 'happy-dom';
import { vi } from 'vitest';
import type { SiteDefinition } from '../../src/adapter/types';
import { createCollector, type CollectorHints } from '../../src/collector';
import type { DeviceSettings } from '../../src/settings';
import type { CaptureRecord, FocusSpanRecord, ItemRecord, VisitRecord } from '../../src/types';

export const T0 = 1_765_000_000_000;

/** A small synthetic site exercising every adapter feature the collector uses. */
export const TEST_DEF: SiteDefinition = {
  id: 'feedsite',
  name: 'Feed site',
  version: '2026.12.17-1',
  min_core: '0.1.0',
  hosts: ['feed.example.com'],
  keep_params: [{ path: '^/search$', params: ['q'] }],
  layouts: [{ id: 'mobile', max_width: 699 }, { id: 'desktop', min_width: 700 }],
  page_types: [{ when: { path: '^/search$' }, type: 'search' }],
  surfaces: [
    { id: 'feedsite:following', arrival: 'chosen', when: { any: [{ path: '^/following$' }, { all: [{ path: '^/$' }, { selector_exists: "[role=tab][aria-selected='true'].following" }] }] } },
    { id: 'feedsite:for_you', arrival: 'served', when: { path: '^/$' } },
    { id: 'feedsite:post', arrival: 'chosen', when: { path: '^/p/' } },
  ],
  private_surfaces: [{ path: '^/dm(?:/|$)' }, { selector_exists: '#dm-drawer[data-open]' }],
  items: {
    selector: '.cell',
    id: { selector: 'a.permalink', attr: 'href', regex: '/p/(\\w+)' },
    fields: {
      author: { selector: '.author', text: true },
      text: { selector: '.body', text: true },
      media_type: [{ if: { selector_exists: 'video' }, value: 'video' }, { if: { selector_exists: 'img' }, value: 'image' }],
    },
    kinds: [
      { if: { selector_exists: '.sponsored' }, kind: 'ad' },
      { if: { selector_exists: '.reposted' }, kind: 'repost' },
    ],
    default_kind: 'post',
    actions: [
      { selector: '.like', action: 'like' },
      { selector: '.save.on', action: 'unsave' },
      { selector: '.save', action: 'save' },
      { selector: 'a[href]', action: 'open' },
    ],
  },
  overlays: ['.modal'],
};

export function cell(id: string, o: { author?: string; text?: string; ad?: boolean; repost?: boolean; attrs?: string; inner?: string } = {}): string {
  return `<div class="cell" ${o.attrs ?? ''}><a class="permalink" href="/p/${id}">#</a><span class="author">${o.author ?? 'alice'}</span>${o.ad ? '<span class="sponsored">Ad</span>' : ''}${o.repost ? '<span class="reposted">reposted</span>' : ''}<div class="body">${o.text ?? `text of ${id}`}</div><button class="like">like</button><button class="save">save</button>${o.inner ?? ''}</div>`;
}

export function feedHtml(cells: string, extra = '', title = 'Feed'): string {
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body><div role="tablist"><a role="tab" class="foryou" aria-selected="true">For you</a><a role="tab" class="following" aria-selected="false">Following</a></div><main id="feed">${cells}</main>${extra}</body></html>`;
}

interface MockIO {
  cb: (entries: unknown[]) => void;
  els: Set<Element>;
  thresholds: number[];
}

export interface Harness {
  win: Window;
  doc: Document;
  c: ReturnType<typeof createCollector>;
  records: CaptureRecord[];
  t(): number;
  advance(ms: number): void;
  /** The clock moves but no timer runs: the machine slept, or the browser froze the tab. */
  sleep(ms: number): void;
  flushMicro(): Promise<void>;
  setVisible(v: boolean): void;
  focusWindow(f: boolean): void;
  /** A click into an embedded frame: the window gets `blur`, the page keeps the focus. */
  focusFrame(): void;
  input(type?: string): void;
  /** Report `el` as `visibleH` px tall on screen out of `itemH`, viewport 800×800. */
  see(el: Element, visibleH: number, itemH?: number): void;
  observed(): Set<Element>;
  ioThresholds(): number[];
  visits(): VisitRecord[];
  lastVisit(): VisitRecord | undefined;
  items(): ItemRecord[];
  lastItem(id: string): ItemRecord | undefined;
  spans(): FocusSpanRecord[];
  navigate(path: string, how?: 'push' | 'poll'): Promise<void>;
  click(el: Element): void;
}

export function setup(o: {
  url?: string;
  html?: string;
  defs?: unknown[];
  settings?: Partial<DeviceSettings>;
  hints?: CollectorHints;
  width?: number;
  start?: boolean;
}): Harness {
  vi.useFakeTimers();
  const width = o.width ?? 800;
  const win = new Window({ url: o.url ?? 'https://feed.example.com/', width, height: 800 });
  win.document.write(o.html ?? feedHtml(cell('a1') + cell('a2')));
  const doc = win.document as unknown as Document;
  let visibility: 'visible' | 'hidden' = 'visible';
  Object.defineProperty(doc, 'visibilityState', { get: () => visibility, configurable: true });
  Object.defineProperty(doc, 'hidden', { get: () => visibility === 'hidden', configurable: true });
  let hasFocus = true;
  doc.hasFocus = () => hasFocus;
  const ios: MockIO[] = [];
  (win as unknown as Record<string, unknown>).IntersectionObserver = class {
    els = new Set<Element>();
    thresholds: number[];
    constructor(public cb: (e: unknown[]) => void, opts?: { threshold?: number[] }) {
      this.thresholds = opts?.threshold ?? [];
      ios.push(this as unknown as MockIO);
    }
    observe(el: Element) { this.els.add(el); }
    unobserve(el: Element) { this.els.delete(el); }
    disconnect() { this.els.clear(); }
    takeRecords() { return []; }
  };
  let t = T0;
  const records: CaptureRecord[] = [];
  const c = createCollector({
    source: 'extension',
    deviceId: '01JDEVICE000000000000000000',
    sink: (r) => records.push(JSON.parse(JSON.stringify(r))),
    definitions: o.defs ?? [TEST_DEF],
    settings: o.settings,
    hints: o.hints,
    window: win as unknown as globalThis.Window,
    now: () => t,
  });
  const h: Harness = {
    win,
    doc,
    c,
    records,
    t: () => t,
    advance(ms) {
      // Step in 1 s increments so the tick timer sees the same clock the test does.
      let left = ms;
      while (left > 0) {
        const step = Math.min(1000, left);
        t += step;
        vi.advanceTimersByTime(step);
        left -= step;
      }
    },
    sleep(ms) {
      t += ms;
    },
    async flushMicro() {
      await Promise.resolve();
      await Promise.resolve();
      t += 200;
      vi.advanceTimersByTime(200);
    },
    setVisible(v) {
      visibility = v ? 'visible' : 'hidden';
      doc.dispatchEvent(new win.Event('visibilitychange') as unknown as Event);
    },
    focusWindow(f) {
      hasFocus = f;
      win.dispatchEvent(new win.Event(f ? 'focus' : 'blur'));
      // The collector judges a blur on the next task: run it without moving the clock.
      vi.advanceTimersByTime(0);
    },
    focusFrame() {
      win.dispatchEvent(new win.Event('blur'));
      vi.advanceTimersByTime(0);
    },
    input(type = 'keydown') {
      doc.dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event);
    },
    see(el, visibleH, itemH = 300) {
      for (const io of ios) {
        if (!io.els.has(el)) continue;
        io.cb([{
          target: el,
          isIntersecting: visibleH > 0,
          intersectionRect: { width: 800, height: visibleH },
          boundingClientRect: { width: 800, height: itemH },
          rootBounds: { width: 800, height: 800 },
          intersectionRatio: visibleH / itemH,
        }]);
      }
    },
    observed: () => new Set(ios.flatMap((io) => [...io.els])),
    ioThresholds: () => ios[0]?.thresholds ?? [],
    visits: () => records.filter((r): r is VisitRecord => r.type === 'visit'),
    lastVisit: () => h.visits().at(-1),
    items: () => records.filter((r): r is ItemRecord => r.type === 'item'),
    lastItem: (id) => h.items().filter((r) => r.platform_item_id === id).at(-1),
    spans: () => records.filter((r): r is FocusSpanRecord => r.type === 'focus_span'),
    async navigate(path, how = 'push') {
      if (how === 'push') win.history.pushState({}, '', path);
      else {
        (win as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(new URL(path, win.location.href).href);
        h.advance(1000);
      }
      await h.flushMicro();
    },
    click(el) {
      el.dispatchEvent(new win.MouseEvent('click', { bubbles: true }) as unknown as Event);
    },
  };
  if (o.start !== false) c.start();
  return h;
}
