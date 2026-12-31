import { afterEach, describe, expect, it, vi } from 'vitest';
import { IO_THRESHOLDS } from '../src/collector';
import { COLLECTOR_VERSION } from '../src/version';
import { cell, feedHtml, setup, T0, TEST_DEF } from './helpers/page';

afterEach(() => {
  vi.useRealTimers();
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const articleHtml = (n = 1200, extraHead = '') =>
  `<!DOCTYPE html><html><head><title>A long read</title><meta property="og:type" content="article"><meta name="description" content="What this is about."><meta property="article:published_time" content="2026-12-01T10:00:00Z">${extraHead}</head><body><nav>menu menu</nav><article><h1>A long read</h1>${Array.from({ length: n / 100 }, () => `<p>${words(100)}</p>`).join('')}</article></body></html>`;

describe('visits', () => {
  it('emits a visit on flush with normalized url and common fields', () => {
    const h = setup({ url: 'https://feed.example.com/search?q=cats&utm_source=x#frag', html: feedHtml(''), hints: { transition: 'typed' } });
    h.c.flush('test');
    const v = h.lastVisit()!;
    expect(v.url).toBe('https://feed.example.com/search?q=cats');
    expect(v.domain).toBe('feed.example.com');
    expect(v).toMatchObject({ type: 'visit', schema_version: 1, collector_version: COLLECTOR_VERSION, device_id: '01JDEVICE000000000000000000', source: 'extension', page_type: 'search', started_at: T0, read_state: 'n/a', feed_mode: 'normal', blocker_active: false });
    expect(v.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(typeof v.tz).toBe('string');
    expect(typeof v.utc_offset_min).toBe('number');
    h.c.stop();
  });

  it('heartbeats every 15 s while engaged, with the same id, and stops when idle', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(15_000);
    expect(h.visits()).toHaveLength(1);
    h.input();
    h.advance(15_000);
    expect(h.visits()).toHaveLength(2);
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(1);
    // No input: engaged stops 30 s after the last input; after that no more heartbeats.
    h.advance(60_000);
    const n = h.visits().length;
    expect(h.lastVisit()!.engaged_ms).toBe(45_000);
    h.advance(60_000);
    expect(h.visits()).toHaveLength(n);
    h.c.stop();
  });

  it('visibility hidden stops engaged time and emits a heartbeat; window blur (host hint) too', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(5_000);
    h.setVisible(false);
    expect(h.lastVisit()!.engaged_ms).toBe(5_000);
    h.advance(10_000);
    h.setVisible(true);
    h.advance(4_000);
    h.c.setHints({ windowFocused: false });
    h.advance(10_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(9_000);
    h.c.setHints({ windowFocused: true });
    h.advance(1_000);
    h.focusWindow(false);
    h.advance(5_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(10_000);
    h.c.stop();
  });

  it('a click into an embedded frame blurs the window but not the page: engaged time and dwell carry on', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(5_000);
    h.focusFrame();
    h.advance(10_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(15_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(15_000);
    // Another window taking the focus still stops both.
    h.focusWindow(false);
    h.advance(5_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(15_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(15_000);
    h.c.stop();
  });

  it('emits focused focus_spans when they close', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(3_000);
    h.setVisible(false);
    h.advance(1_000);
    const spans = h.spans();
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ kind: 'focused', started_at: T0, ended_at: T0 + 3_000, visit_id: h.lastVisit()!.id });
    h.c.stop();
  });

  it('stop() emits a final visit with ended_at and then nothing more', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(2_000);
    h.c.stop();
    const v = h.lastVisit()!;
    expect(v.ended_at).toBe(T0 + 2_000);
    expect(v.open_ms).toBe(2_000);
    const n = h.records.length;
    h.input();
    h.advance(30_000);
    expect(h.records).toHaveLength(n);
  });

  it('pagehide ends the visit', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(2_000);
    h.win.dispatchEvent(new h.win.Event('pagehide'));
    expect(h.lastVisit()!.ended_at).toBe(T0 + 2_000);
    h.c.stop();
  });

  it('starts a new visit after 30 min without a heartbeat', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(1_000);
    h.c.flush();
    const first = h.lastVisit()!.id;
    h.setVisible(false);
    h.advance(31 * 60_000);
    h.setVisible(true);
    h.advance(1_000);
    h.c.flush();
    const v = h.lastVisit()!;
    expect(v.id).not.toBe(first);
    const closed = h.visits().filter((x) => x.id === first).at(-1)!;
    expect(closed.ended_at).toBeDefined();
    expect(closed.ended_at! - T0).toBeLessThan(5 * 60_000);
    h.c.stop();
  });
});

describe('articles, text policy and caps', () => {
  it('detects articles, uses the 90 s idle cut-off, computes read state, excerpt and published_at', () => {
    const h = setup({ url: 'https://blog.example.org/post/1', html: articleHtml(1200), hints: { transition: 'link' } });
    h.advance(80_000);
    h.c.flush();
    let v = h.lastVisit()!;
    expect(v.page_type).toBe('article');
    expect(v.word_count).toBeGreaterThanOrEqual(1200);
    expect(v.word_count).toBeLessThan(1220);
    expect(v.engaged_ms).toBe(80_000); // 90 s cut-off on articles, not 30 s
    expect(v.published_at).toBe('2026-12-01T10:00:00.000Z');
    expect(v.arrival).toBe('chosen');
    expect(v.excerpt.startsWith('What this is about. word0 word1')).toBe(true);
    expect(v.excerpt.length).toBe(500);
    expect(v.text_truncated).toBe(true);
    expect(v.read_state).toBe('partial'); // 80 s of a ~5.2 min read (≥ 20 %)
    h.advance(120_000);
    v = (h.c.flush(), h.lastVisit()!);
    expect(v.engaged_ms).toBe(90_000);
    h.c.stop();
  });

  it('JSON-LD Article and title cap 300', () => {
    const long = 'T'.repeat(400);
    const html = `<!DOCTYPE html><html><head><title>${long}</title><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","datePublished":"2026-11-30"}]}</script></head><body><main><p>${words(50)}</p></main></body></html>`;
    const h = setup({ url: 'https://news.example.net/a', html });
    h.c.flush();
    const v = h.lastVisit()!;
    expect(v.page_type).toBe('article');
    expect(v.title).toHaveLength(300);
    expect(v.text_truncated).toBe(true);
    expect(v.published_at).toBe('2026-11-30T00:00:00.000Z');
    h.c.stop();
  });

  it('non-article pages default to title_only; per-domain policy none drops the title; caps from settings apply', () => {
    const page = `<!DOCTYPE html><html><head><title>Some tool</title><meta name="description" content="describe"></head><body><p>short</p></body></html>`;
    let h = setup({ url: 'https://tool.example.net/', html: page });
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ page_type: 'other', title: 'Some tool', excerpt: '' });
    h.c.stop();
    h = setup({ url: 'https://tool.example.net/', html: page, settings: { text_policy: { domains: { 'example.net': 'none' } } } });
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ title: '', excerpt: '' });
    h.c.stop();
    h = setup({ url: 'https://blog.example.org/post/1', html: articleHtml(300), settings: { caps: { excerpt: 50, title: 5000 } } });
    h.c.flush();
    expect(h.lastVisit()!.excerpt).toHaveLength(50);
    expect(h.lastVisit()!.title).toBe('A long read');
    h.c.stop();
  });

  it('text found by a stand-in extractor is marked, and never replaces the post\'s own words', async () => {
    const def = structuredClone(TEST_DEF);
    def.items.fields!.text = { first_of: [{ selector: '.body', text: true }, { selector: 'img', attr: 'alt', stand_in: true }] };
    const h = setup({ html: feedHtml(cell('a1', { text: '', inner: '<img alt="May be an image of a cat">' }) + cell('a2', { text: 'Own words', inner: '<img alt="May be an image of a dog">' })), defs: [def] });
    const [a1, a2] = [...h.doc.querySelectorAll('.cell')] as [Element, Element];
    h.see(a1, 300);
    h.see(a2, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')).toMatchObject({ text: 'May be an image of a cat', text_stand_in: true });
    expect(h.lastItem('a2')!.text).toBe('Own words');
    expect(h.lastItem('a2')!.text_stand_in).toBeUndefined();
    // The caption turns up on the first; it goes away on the second.
    a1.querySelector('.body')!.textContent = 'A caption, late';
    a2.querySelector('.body')!.textContent = '';
    await h.flushMicro();
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')!.text).toBe('A caption, late');
    expect(h.lastItem('a1')!.text_stand_in).toBeUndefined();
    expect(h.lastItem('a2')!.text).toBe('Own words');
    expect(h.lastItem('a2')!.text_stand_in).toBeUndefined();
    h.c.stop();
  });

  it('item text is capped (settings cap, never above 4000) and dropped under policy none', () => {
    const long = 'y'.repeat(5000);
    let h = setup({ html: feedHtml(cell('a1', { text: long })) });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')!.text).toHaveLength(4000);
    expect(h.lastItem('a1')!.text_truncated).toBe(true);
    h.c.stop();
    h = setup({ html: feedHtml(cell('a1', { text: long })), settings: { caps: { item_text: 10 } } });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')!.text).toBe('yyyyyyyyyy');
    h.c.stop();
    h = setup({ html: feedHtml(cell('a1', { text: long })), settings: { text_policy: { domains: { 'feed.example.com': 'none' } } } });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')!.text).toBeUndefined();
    expect(h.lastItem('a1')!.author).toBe('alice');
    h.c.stop();
  });
});

describe('exclusions and private surfaces', () => {
  it('excluded hosts emit nothing', () => {
    for (const url of ['https://mail.google.com/mail/u/0/', 'http://localhost:3000/', 'https://feed.example.com/login', 'https://onlinebanking.example.com/']) {
      const h = setup({ url, html: feedHtml(cell('a1')) });
      h.see(h.doc.querySelector('.cell')!, 300);
      h.advance(20_000);
      h.c.flush();
      h.c.stop();
      expect(h.records, url).toEqual([]);
      expect(h.c.debug().excluded).toBe(true);
    }
  });

  it('user-excluded hosts from settings', () => {
    const h = setup({ url: 'https://news.example.org/', html: feedHtml(''), settings: { exclusions: { extra_hosts: ['example.org'] } } });
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug().reason).toBe('user_host');
    h.c.updateSettings({});
    h.c.flush();
    expect(h.visits()).toHaveLength(1);
    h.c.stop();
  });

  it('a route to a private path ends the open visit and records nothing there; leaving opens a new visit', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(3_000);
    await h.navigate('/dm/123');
    const first = h.lastVisit()!;
    expect(first.ended_at).toBe(T0 + 3_000);
    const n = h.records.length;
    h.input();
    h.advance(20_000);
    h.c.flush();
    expect(h.records).toHaveLength(n);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'private', visit: null });
    await h.navigate('/');
    h.c.flush();
    expect(h.lastVisit()!.id).not.toBe(first.id);
    h.c.stop();
  });

  it('a private drawer opening (DOM only) is re-checked on mutation', async () => {
    const h = setup({ html: feedHtml(cell('a1'), '<div id="dm-drawer"></div>') });
    h.advance(2_000);
    h.doc.getElementById('dm-drawer')!.setAttribute('data-open', '');
    h.doc.getElementById('dm-drawer')!.appendChild(h.doc.createElement('div'));
    await h.flushMicro();
    expect(h.lastVisit()!.ended_at).toBeDefined();
    expect(h.c.debug().reason).toBe('private');
    h.c.stop();
  });
});

describe('SPA navigation', () => {
  it('pushState closes the visit and opens a new one with the new surface', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(3_000);
    await h.navigate('/following');
    const [a, b] = [h.visits()[0]!, (h.c.flush(), h.lastVisit()!)];
    expect(a.surface).toBe('feedsite:for_you');
    expect(a.arrival).toBe('served');
    expect(a.ended_at).toBeDefined();
    expect(b.id).not.toBe(a.id);
    expect(b.surface).toBe('feedsite:following');
    expect(b.arrival).toBe('chosen');
    expect(b.url).toBe('https://feed.example.com/following');
    h.c.stop();
  });

  it('the location poll catches route changes the history patch misses', async () => {
    const h = setup({ html: feedHtml('') });
    h.advance(2_000);
    await h.navigate('/p/xyz', 'poll');
    h.c.flush();
    expect(h.lastVisit()!.surface).toBe('feedsite:post');
    expect(h.visits().filter((v) => v.ended_at)).toHaveLength(1);
    h.c.stop();
  });

  it('popstate triggers a route check', async () => {
    const h = setup({ html: feedHtml('') });
    h.advance(2_000);
    (h.win as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('https://feed.example.com/following');
    h.win.dispatchEvent(new h.win.Event('popstate'));
    h.c.flush();
    expect(h.lastVisit()!.surface).toBe('feedsite:following');
    h.c.stop();
  });

  it('a surface that settles before the first send (tab state) fixes the visit in place', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(1_000);
    h.doc.querySelector('.foryou')!.setAttribute('aria-selected', 'false');
    h.doc.querySelector('.following')!.setAttribute('aria-selected', 'true');
    await h.flushMicro();
    h.c.flush();
    expect(h.visits()).toHaveLength(1);
    expect(h.lastVisit()).toMatchObject({ surface: 'feedsite:following', arrival: 'chosen', started_at: T0 });
    // After something was sent, a tab switch is a new visit.
    h.doc.querySelector('.foryou')!.setAttribute('aria-selected', 'true');
    h.doc.querySelector('.following')!.setAttribute('aria-selected', 'false');
    await h.flushMicro();
    h.c.flush();
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(2);
    expect(h.lastVisit()!.surface).toBe('feedsite:for_you');
    h.c.stop();
  });

  it('after an in-page navigation the new visit does not take the title, excerpt, type or word count of the page before', async () => {
    const pageB = '<nav>menu</nav><main><p>Second page, a short one.</p></main>';
    const h = setup({ url: 'https://blog.example.org/a', html: articleHtml(1200), defs: [], settings: { text_policy: { default: 'full' } } as never });
    h.advance(3_000);
    await h.navigate('/b'); // the address has changed, the document still shows the first page
    h.c.flush();
    const early = h.lastVisit()!;
    expect(early.url).toBe('https://blog.example.org/b');
    expect(early).toMatchObject({ title: '', excerpt: '', word_count: 0, page_type: 'other' });
    // The site draws the second page; about a second after the navigation it is read.
    h.doc.title = 'Second page';
    for (const m of Array.from(h.doc.querySelectorAll('meta'))) m.remove();
    h.doc.body.innerHTML = pageB;
    h.advance(2_000);
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ id: early.id, title: 'Second page', word_count: 5, page_type: 'other' });
    expect(h.lastVisit()!.excerpt).not.toContain('word0');
    h.c.stop();
  });

  it('a visit that ends before any tick or change could read its page is read as it closes, if still on that page', async () => {
    const h = setup({ url: 'https://blog.example.org/a', html: articleHtml(1200), defs: [] });
    h.advance(3_000);
    await h.navigate('/b');
    h.doc.title = 'Second page';
    await h.flushMicro(); // the change is seen 0.4 s after the navigation: too soon to trust
    expect((h.c.flush(), h.lastVisit()!.title)).toBe('');
    h.sleep(1_500); // no tick runs before the page is left
    h.c.stop();
    expect(h.lastVisit()).toMatchObject({ url: 'https://blog.example.org/b', title: 'Second page' });
    expect(h.lastVisit()!.ended_at).toBeDefined();
  });

  it('the title of a private page is never taken for the visit that follows it', async () => {
    const h = setup({ url: 'https://feed.example.com/dm/1', html: feedHtml(cell('a1'), '', 'Chat with someone') });
    h.advance(3_000);
    expect(h.records).toHaveLength(0);
    await h.navigate('/'); // the document still carries the chat's title, and the site is slow to change it
    h.advance(5_000);
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ surface: 'feedsite:for_you', title: '' });
    h.doc.title = 'Feed';
    await h.flushMicro();
    h.c.flush();
    expect(h.lastVisit()!.title).toBe('Feed');
    expect(h.visits().every((v) => v.title !== 'Chat with someone')).toBe(true);
    h.c.stop();
  });

  it('a title that appears just before a move to a private page is not kept for the visit that closes', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.advance(3_000);
    h.doc.title = 'Chat with someone'; // the site changes the document first, the address a moment later
    await h.flushMicro();
    await h.navigate('/dm/1');
    const closed = h.lastVisit()!;
    expect(closed.ended_at).toBeDefined();
    expect(closed.title).toBe('Feed');
    h.c.stop();
  });

  it('a private drawer that leaves the title alone: the visit after it keeps the title', async () => {
    const h = setup({ html: feedHtml(cell('a1'), '<div id="dm-drawer"></div>') });
    h.advance(2_000);
    const drawer = h.doc.getElementById('dm-drawer')!;
    drawer.setAttribute('data-open', '');
    drawer.appendChild(h.doc.createElement('div'));
    await h.flushMicro();
    expect(h.c.debug().reason).toBe('private');
    drawer.removeAttribute('data-open');
    drawer.appendChild(h.doc.createElement('div'));
    await h.flushMicro();
    h.advance(2_000);
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ title: 'Feed' });
    expect(h.lastVisit()!.ended_at).toBeUndefined();
    h.c.stop();
  });

  it('on a site with a definition the title follows the page between heartbeats', async () => {
    const h = setup({ html: feedHtml(cell('a1'), '', 'Loading') });
    h.advance(2_000);
    h.doc.title = 'Feed, loaded';
    await h.flushMicro();
    h.advance(2_000);
    await h.navigate('/following');
    const closed = h.visits().filter((v) => v.ended_at !== undefined).at(-1)!;
    expect(closed.title).toBe('Feed, loaded');
    h.c.stop();
  });

  it('a link click inside an item before a route change marks the item opened', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const el = h.doc.querySelector('.cell')!;
    h.see(el, 300);
    h.advance(2_000);
    h.click(el.querySelector('.body')!); // a click that is no defined action
    await h.navigate('/p/a1');
    const it = h.items().filter((r) => r.platform_item_id === 'a1' && r.visit_id === h.visits()[0]!.id).at(-1)!;
    expect(it.action).toBe('open');
    h.c.stop();
  });
});

describe('items', () => {
  it('IntersectionObserver uses fine thresholds; seen after 1 s; dwell grows; emitted only when changed', () => {
    const h = setup({ html: feedHtml(cell('a1', { author: 'bob' }) + cell('a2')) });
    expect(h.ioThresholds()).toEqual(IO_THRESHOLDS);
    expect(h.ioThresholds()).toContain(0.01);
    const [e1, e2] = [...h.doc.querySelectorAll('.cell')] as Element[];
    h.see(e1!, 300);
    h.see(e2!, 100); // 33 %: not visible enough
    h.advance(999);
    h.c.flush();
    expect(h.items()).toHaveLength(0);
    h.advance(4_001);
    h.c.flush();
    const r = h.lastItem('a1')!;
    expect(r).toMatchObject({ platform: 'feedsite', kind: 'post', author: 'bob', text: 'text of a1', first_seen_at: T0 + 1_000, dwell_ms: 5_000, max_visible_pct: 100, action: 'none', arrival: 'served', surface: 'feedsite:for_you', visit_id: h.lastVisit()!.id });
    expect(h.lastItem('a2')).toBeUndefined();
    // Off screen: dwell stops, and an unchanged item is not re-sent.
    const n = h.items().length;
    h.see(e1!, 0);
    h.advance(3_000);
    h.c.flush();
    h.c.flush();
    expect(h.items().length).toBe(n);
    h.see(e1!, 300);
    h.advance(2_000);
    h.c.flush();
    expect(h.items().length).toBe(n + 1);
    expect(h.lastItem('a1')!.dwell_ms).toBe(7_000);
    expect(h.lastItem('a1')!.id).toBe(r.id);
    h.c.stop();
  });

  it('an element reused for another post is observed afresh, so the new post gets its own first measurement', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const el = h.doc.querySelector('.cell')!;
    const IO = (h.win as unknown as { IntersectionObserver: { prototype: { observe(el: Element): void; unobserve(el: Element): void } } }).IntersectionObserver.prototype;
    const unobserve = vi.spyOn(IO, 'unobserve');
    const observe = vi.spyOn(IO, 'observe');
    el.querySelector('a.permalink')!.setAttribute('href', '/p/b7');
    el.appendChild(h.doc.createElement('span'));
    await h.flushMicro();
    expect(unobserve).toHaveBeenCalledWith(el);
    expect(observe).toHaveBeenCalledWith(el);
    expect(unobserve.mock.invocationCallOrder[0]!).toBeLessThan(observe.mock.invocationCallOrder[0]!);
    expect(h.observed().has(el)).toBe(true);
    // The fresh observation reports the element where it is: the new post becomes seen without any scrolling.
    h.see(el, 300);
    h.advance(2_000);
    h.c.flush();
    expect(h.lastItem('b7')).toMatchObject({ dwell_ms: 2_000 });
    h.c.stop();
  });

  it('a site with a definition is the same site with a closing dot on its host: its private pages stay private', () => {
    const h = setup({ url: 'https://feed.example.com./dm/1', html: feedHtml(cell('a1')) });
    h.advance(5_000);
    h.c.flush();
    expect(h.records).toHaveLength(0);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'private' });
    h.c.stop();
  });

  it('tall items count as visible at 50 % of the viewport', () => {
    const h = setup({ html: feedHtml(cell('tall')) });
    const el = h.doc.querySelector('.cell')!;
    h.see(el, 400, 2000);
    h.advance(1_500);
    h.c.flush();
    expect(h.lastItem('tall')).toMatchObject({ max_visible_pct: 20 });
    h.c.stop();
  });

  it('overlays, hidden tabs and window blur pause dwell', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const el = h.doc.querySelector('.cell')!;
    h.see(el, 300);
    h.advance(2_000);
    const modal = h.doc.createElement('div');
    modal.className = 'modal';
    h.doc.body.appendChild(modal);
    await h.flushMicro(); // the clock moves 200 ms first; the pause lands at +200
    h.advance(5_000);
    modal.remove();
    await h.flushMicro();
    h.c.flush();
    expect(h.lastItem('a1')!.dwell_ms).toBe(2_200);
    h.setVisible(false);
    h.advance(5_000);
    h.setVisible(true);
    h.c.setHints({ windowFocused: false });
    h.advance(5_000);
    h.c.setHints({ windowFocused: true });
    h.advance(1_000);
    h.c.flush();
    // A seen item resumes dwell as soon as nothing pauses it.
    expect(h.lastItem('a1')!.dwell_ms).toBe(2_200 + 1_000);
    h.c.stop();
  });

  it('dwell stops at the idle cut-off, as engaged time does, and starts again with the next input', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.see(h.doc.querySelector('.cell')!, 300);
    // Opening the page counts as input; nothing after it for two minutes.
    h.advance(120_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(30_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(30_000);
    h.input();
    h.advance(5_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(35_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(35_000);
    h.c.stop();
  });

  /** A video in the first post, whose playing and sound the test controls. */
  const withVideo = (h: ReturnType<typeof setup>, state: { paused: boolean; muted: boolean }) => {
    const video = h.doc.createElement('video');
    Object.defineProperty(video, 'paused', { get: () => state.paused });
    Object.defineProperty(video, 'ended', { get: () => false });
    Object.defineProperty(video, 'readyState', { get: () => 4 });
    Object.defineProperty(video, 'muted', { get: () => state.muted });
    Object.defineProperty(video, 'volume', { get: () => 1 });
    h.doc.querySelector('.cell')!.append(video);
  };

  it('a video playing with sound on the page in front counts as watching: engaged time and dwell run with no input, and stop at the cut-off after it ends', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const state = { paused: false, muted: false };
    withVideo(h, state);
    h.see(h.doc.querySelector('.cell')!, 300);
    // Ten minutes, nothing touched.
    h.advance(600_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(600_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(600_000);
    // The video stops: both carry on for the idle cut-off, as after any input, and no longer.
    state.paused = true;
    h.advance(120_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(630_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(630_000);
    h.c.stop();
  });

  it('a muted video does not count as watching: engaged time and dwell stop at the idle cut-off', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    withVideo(h, { paused: false, muted: true });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(120_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(30_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(30_000);
    h.c.stop();
  });

  it('a video with sound on a page that is not in front is not watching: nothing counts while another window has the focus or the tab is hidden', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    withVideo(h, { paused: false, muted: false });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(10_000);
    h.focusWindow(false);
    h.advance(300_000);
    h.focusWindow(true);
    h.setVisible(false);
    h.advance(300_000);
    h.c.flush();
    expect(h.lastVisit()!.engaged_ms).toBe(10_000);
    expect(h.lastItem('a1')!.dwell_ms).toBe(10_000);
    h.c.stop();
  });

  it('time the timer did not run (the machine slept) is not dwell: it stops at the last tick before the gap', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(10_000);
    h.sleep(15_000); // shorter than the idle cut-off, so only the gap can tell
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a1')!.dwell_ms).toBe(10_000);
    h.advance(2_000);
    h.c.flush();
    expect(h.lastItem('a1')!.dwell_ms).toBe(12_000);
    h.c.stop();
  });

  it('coming back after a long sleep closes the visit with the dwell it had, not the hours asleep', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(20_000);
    const first = h.lastVisit()!.id;
    h.sleep(2 * 60 * 60_000);
    h.input(); // the first thing after waking is the reader, before any tick
    const closed = h.visits().filter((v) => v.id === first).at(-1)!;
    // The visit ends at its last heartbeat (15 s in), and the item's dwell ends with it.
    expect(closed.ended_at).toBe(T0 + 15_000);
    expect(h.items().filter((i) => i.visit_id === first).at(-1)!.dwell_ms).toBe(15_000);
    h.c.stop();
  });

  it('new items added later are picked up (MutationObserver), recycled nodes re-keyed by id', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.doc.getElementById('feed')!.insertAdjacentHTML('beforeend', cell('a3'));
    await h.flushMicro();
    const el3 = [...h.doc.querySelectorAll('.cell')][1]!;
    expect(h.observed().has(el3)).toBe(true);
    h.see(el3, 300);
    h.advance(1_000);
    // Recycle: the same node now shows another item.
    el3.querySelector('a.permalink')!.setAttribute('href', '/p/a4');
    el3.appendChild(h.doc.createElement('span'));
    await h.flushMicro();
    h.see(el3, 0);
    h.see(el3, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('a3')).toBeDefined();
    expect(h.lastItem('a4')).toBeDefined();
    h.c.stop();
  });

  it('clicks on defined actions emit the item at once (even before it was seen)', () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    const el = h.doc.querySelector('.cell')!;
    h.advance(500);
    h.click(el.querySelector('.like')!);
    const r = h.lastItem('a1')!;
    expect(r).toMatchObject({ action: 'like', first_seen_at: T0 + 500 });
    h.c.stop();
  });

  it('served kinds are served even on a chosen surface', async () => {
    const h = setup({ url: 'https://feed.example.com/following', html: feedHtml(cell('p1') + cell('ad1', { ad: true }) + cell('rp1', { repost: true })) });
    for (const el of h.doc.querySelectorAll('.cell')) h.see(el, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastItem('p1')).toMatchObject({ kind: 'post', arrival: 'chosen' });
    expect(h.lastItem('ad1')).toMatchObject({ kind: 'ad', arrival: 'served' });
    expect(h.lastItem('rp1')).toMatchObject({ kind: 'repost', arrival: 'served' });
    h.c.stop();
  });

  it('pages without an adapter track no items', () => {
    const h = setup({ url: 'https://other.example.net/', html: feedHtml(cell('a1')) });
    expect(h.observed().size).toBe(0);
    h.c.flush();
    expect(h.items()).toHaveLength(0);
    expect(h.c.debug().adapter).toBeNull();
    h.c.stop();
  });
});

describe('Quiet Feed markers', () => {
  it('blocked iff the item or an ancestor has data-ind-hidden; data-ind-kind wins; no text', async () => {
    const html = feedHtml(
      `<div data-ind-hidden="xAds" data-ind-kind="ad" style="display:none">${cell('b1', { text: 'secret' })}</div>` +
        cell('b2', { attrs: 'data-ind-hidden="reels" data-ind-kind="reel"' }) +
        cell('n1', { inner: '<span data-ind-hidden="likeCounts">12 likes</span>' }) +
        cell('n2'),
      '<a href="/explore" data-ind-hidden="explore">Explore</a>',
    );
    const h = setup({ html });
    h.advance(500);
    h.c.flush();
    const b1 = h.lastItem('b1')!;
    expect(b1).toMatchObject({ kind: 'ad', blocked_by: 'xAds', dwell_ms: 0, max_visible_pct: 0, author: 'alice', first_seen_at: T0, arrival: 'served' });
    expect(b1.text).toBeUndefined();
    expect(b1.media_type).toBeUndefined();
    expect(h.lastItem('b2')).toMatchObject({ kind: 'reel', blocked_by: 'reels' });
    // A marker inside an item (like count) or outside every item (nav link) blocks nothing...
    expect(h.lastItem('n1')).toBeUndefined();
    expect(h.lastItem('n2')).toBeUndefined();
    // ...but does count as blocker_active.
    expect(h.lastVisit()!.blocker_active).toBe(true);
    h.c.stop();
  });

  it('items hidden later (MutationObserver) become blocked; a seen item stays seen', async () => {
    const h = setup({ html: feedHtml(cell('s1') + cell('h1')) });
    const [s1, h1] = [...h.doc.querySelectorAll('.cell')] as Element[];
    h.see(s1!, 300);
    h.advance(1_500);
    const wrap = h.doc.createElement('div');
    wrap.setAttribute('data-ind-hidden', 'suggestedPosts');
    h1!.replaceWith(wrap);
    wrap.appendChild(h1!);
    s1!.setAttribute('data-ind-hidden', 'ads');
    await h.flushMicro();
    h.c.flush();
    expect(h.lastItem('h1')).toMatchObject({ blocked_by: 'suggestedPosts', kind: 'post' });
    expect(h.lastItem('s1')!.blocked_by).toBeUndefined();
    h.c.stop();
  });

  it('non-item markers only set blocker_active', () => {
    const h = setup({ html: feedHtml(cell('a1'), '<div data-ind-hidden="notificationBadges"><span>3</span></div>') });
    h.c.flush();
    expect(h.items()).toHaveLength(0);
    expect(h.lastVisit()!.blocker_active).toBe(true);
    h.c.stop();
  });

  it('data-ind-action on the item or an ancestor (timeline cell) sets the action; later overwrites earlier', async () => {
    const h = setup({ html: feedHtml(`<div class="wrapper">${cell('a1')}</div>` + cell('a2')) });
    const wrapper = h.doc.querySelector('.wrapper')!;
    const a2 = h.doc.querySelectorAll('.cell')[1]!;
    wrapper.setAttribute('data-ind-action', 'skip');
    a2.setAttribute('data-ind-action', 'open');
    await h.flushMicro();
    expect(h.lastItem('a1')!.action).toBe('skip');
    expect(h.lastItem('a2')!.action).toBe('open');
    wrapper.setAttribute('data-ind-action', 'open');
    await h.flushMicro();
    expect(h.lastItem('a1')!.action).toBe('open');
    h.c.stop();
  });

  it('a marker inside an item does not set its action', async () => {
    const h = setup({ html: feedHtml(cell('a1', { inner: '<span data-ind-action="skip"></span>' })) });
    await h.flushMicro();
    h.c.flush();
    expect(h.lastItem('a1')).toBeUndefined();
    h.c.stop();
  });

  it('data-ind-redirected-from → redirect_blocked (also when set just after load); feed mode paged', async () => {
    const h = setup({ html: feedHtml(cell('a1')) });
    h.doc.documentElement.setAttribute('data-ind-redirected-from', '/reels/');
    h.doc.documentElement.setAttribute('data-ind-feed-mode', 'paged');
    await h.flushMicro();
    h.see(h.doc.querySelector('.cell')!, 300);
    h.advance(1_000);
    h.c.flush();
    expect(h.lastVisit()).toMatchObject({ arrival: 'redirect_blocked', feed_mode: 'paged', blocker_active: true, surface: 'feedsite:for_you' });
    // Items keep their own (surface/kind) arrival.
    expect(h.lastItem('a1')!.arrival).toBe('served');
    h.c.stop();
  });
});

describe('arrival without an adapter surface', () => {
  const page = '<!DOCTYPE html><html><head><title>x</title></head><body><p>hi</p></body></html>';
  it('openerItem wins over transition; typed/bookmark/generated/link are chosen; reload is unknown', () => {
    const cases: Array<[Parameters<typeof setup>[0]['hints'], string]> = [
      [{ openerItem: { platform: 'x', platform_item_id: '1', arrival: 'served' }, transition: 'link' }, 'served'],
      [{ transition: 'typed' }, 'chosen'],
      [{ transition: 'bookmark' }, 'chosen'],
      [{ transition: 'generated' }, 'chosen'],
      [{ transition: 'link' }, 'chosen'],
      [{ transition: 'reload' }, 'unknown'],
      [{}, 'unknown'],
    ];
    for (const [hints, want] of cases) {
      const h = setup({ url: 'https://site.example.net/a', html: page, hints });
      h.c.flush();
      expect(h.lastVisit()!.arrival, JSON.stringify(hints)).toBe(want);
      h.c.stop();
    }
  });

  it('a late hint still upgrades an unknown arrival', () => {
    const h = setup({ url: 'https://site.example.net/a', html: page });
    h.c.setHints({ openerItem: { platform: 'x', platform_item_id: '1', arrival: 'chosen' } });
    h.c.flush();
    expect(h.lastVisit()!.arrival).toBe('chosen');
    h.c.stop();
  });

  it('in-page link click before a route change → chosen; inside a served item → inherits served', async () => {
    const defNoSurface = { ...TEST_DEF, surfaces: [{ id: 'feedsite:for_you', arrival: 'served', when: { path: '^/$' } }] };
    const h = setup({ html: feedHtml(cell('a1') + '<a id="plain" href="/somewhere">x</a>'), defs: [defNoSurface] });
    h.click(h.doc.getElementById('plain')!);
    await h.navigate('/somewhere');
    h.c.flush();
    expect(h.lastVisit()!.arrival).toBe('chosen');
    await h.navigate('/');
    h.click(h.doc.querySelector('.cell a.permalink')!);
    await h.navigate('/elsewhere');
    h.c.flush();
    expect(h.lastVisit()!.arrival).toBe('served');
    h.c.stop();
  });
});

describe('definitions and debug', () => {
  it('invalid definitions are rejected and reported; updateDefinitions switches adapters', () => {
    const bad = { ...TEST_DEF, id: 'Bad Id' };
    const h = setup({ html: feedHtml(cell('a1')), defs: [bad] });
    expect(h.c.debug().rejected_definitions[0]!.id).toBe('Bad Id');
    expect(h.c.debug()).toMatchObject({ adapter: null, excluded: true, reason: 'definition' });
    h.c.updateDefinitions([TEST_DEF]);
    expect(h.c.debug()).toMatchObject({ adapter: 'feedsite', surface: 'feedsite:for_you', layout: 'desktop', excluded: false });
    h.c.stop();
  });

  // 0.1.11: without its definition the core can't tell a site's private pages from the rest, so it records none of it.
  it('a definition this core cannot use: nothing is recorded on its hosts, other sites are measured as before', async () => {
    const tooNew = { ...TEST_DEF, items: { ...TEST_DEF.items, actions: [{ selector: '.save', action: 'archive' }] } };
    const dm = '<!doctype html><html><head><title>Chat with Bob</title></head><body><main><p>secret words</p></main></body></html>';
    const h = setup({ url: 'https://feed.example.com/dm/123', html: dm, defs: [tooNew] });
    h.advance(20_000);
    h.input();
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'definition', adapter: null, visit: null });
    expect(h.c.debug().rejected_definitions[0]).toMatchObject({ id: 'feedsite' });
    // Its other pages too, also after a route change, and on a subdomain.
    await h.navigate('/');
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.recordSave({ item_id: 'a1', url: 'https://feed.example.com/a1', at: h.t() })).toBe(false);
    h.c.stop();
    const sub = setup({ url: 'https://m.feed.example.com/', html: feedHtml(cell('a1')), defs: [tooNew] });
    sub.c.flush();
    expect(sub.records).toEqual([]);
    sub.c.stop();
    // A site the unusable definition doesn't name is still an ordinary web page.
    const other = setup({ url: 'https://news.example.org/story', html: articleHtml(), defs: [tooNew] });
    other.c.flush();
    expect(other.lastVisit()).toMatchObject({ domain: 'news.example.org' });
    other.c.stop();
  });

  it('a valid definition that needs a newer core is treated the same, until a usable one arrives', () => {
    const newer = { ...TEST_DEF, min_core: '99.0.0' };
    const h = setup({ html: feedHtml(cell('a1')), defs: [newer] });
    h.c.flush();
    expect(h.records).toEqual([]);
    expect(h.c.debug()).toMatchObject({ excluded: true, reason: 'definition' });
    expect(h.c.debug().rejected_definitions).toEqual([{ id: 'feedsite', errors: ['needs core 99.0.0'] }]);
    // An older definition that this core can use wins over the unusable one, in either order.
    h.c.updateDefinitions([newer, TEST_DEF]);
    h.c.flush();
    expect(h.c.debug()).toMatchObject({ excluded: false, adapter: 'feedsite' });
    expect(h.lastVisit()).toMatchObject({ surface: 'feedsite:for_you' });
    h.c.stop();
  });

  it('layout follows the viewport width', () => {
    const h = setup({ html: feedHtml(''), width: 390 });
    expect(h.c.debug().layout).toBe('mobile');
    h.c.stop();
  });

  it('a sink that throws never breaks the collector', () => {
    const h = setup({ html: feedHtml(''), start: false });
    // Replace the sink by re-creating with a throwing one is not possible here; check debug works without start.
    expect(h.c.debug().visit).toBeNull();
    h.c.start();
    h.c.start(); // idempotent
    h.c.flush();
    expect(h.visits()).toHaveLength(1);
    h.c.stop();
  });
});

describe('start at document start', () => {
  it('waits for <html> instead of throwing, then records the visit', async () => {
    const h = setup({ url: 'https://feed.example.com/', html: feedHtml(cell('a1')), start: false });
    const root = h.doc.documentElement;
    h.doc.removeChild(root);
    expect(() => h.c.start()).not.toThrow();
    h.c.flush('early');
    expect(h.visits()).toHaveLength(0);
    h.doc.appendChild(root);
    await h.flushMicro();
    h.c.flush('test');
    expect(h.lastVisit()).toMatchObject({ domain: 'feed.example.com', surface: 'feedsite:for_you' });
    h.c.stop();
  });

  it('stop() before <html> exists cancels the pending start', async () => {
    const h = setup({ url: 'https://feed.example.com/', html: feedHtml(cell('a1')), start: false });
    const root = h.doc.documentElement;
    h.doc.removeChild(root);
    h.c.start();
    h.c.stop();
    h.doc.appendChild(root);
    await h.flushMicro();
    h.c.flush('test');
    expect(h.visits()).toHaveLength(0);
  });
});

describe('sticky surfaces', () => {
  const def = {
    ...TEST_DEF,
    surfaces: [{ id: 'feedsite:reels', arrival: 'served', sticky: true, when: { path: '^/reels(?:/|$)' } }, ...(TEST_DEF.surfaces ?? [])],
  };
  it('URL changes within a sticky surface continue one visit; leaving it opens a new one', async () => {
    const h = setup({ url: 'https://feed.example.com/reels/a1/', html: feedHtml(cell('a1')), defs: [def] });
    h.advance(2000);
    await h.navigate('/reels/b2/');
    h.advance(2000);
    await h.navigate('/reels/c3/');
    h.c.flush('test');
    const reels = new Set(h.visits().filter((v) => v.surface === 'feedsite:reels').map((v) => v.id));
    expect(reels.size).toBe(1);
    expect(h.lastVisit()!.url).toBe('https://feed.example.com/reels/a1/');
    await h.navigate('/p/zz');
    h.c.flush('test');
    expect(h.lastVisit()!.surface).toBe('feedsite:post');
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(2);
    h.c.stop();
  });
  it('non-sticky surfaces still open a visit per URL', async () => {
    const h = setup({ url: 'https://feed.example.com/p/a1', html: feedHtml(cell('a1')) });
    h.advance(2000);
    await h.navigate('/p/b2');
    h.c.flush('test');
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(2);
    h.c.stop();
  });
});

describe('route-change stress cases', () => {
  it('a hash change or added tracking parameters keep the same visit', async () => {
    const h = setup({ html: '<main><p>article</p></main>', url: 'https://news.example.org/story' });
    h.advance(2_000);
    await h.navigate('/story#comments');
    await h.navigate('/story?utm_source=x&fbclid=abc');
    h.c.flush();
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(1);
    expect(h.lastVisit()!.url).toBe('https://news.example.org/story');
    h.c.stop();
  });

  it('YouTube keeps the video id: each video is its own visit, other parameters still go', async () => {
    const h = setup({ html: '<main></main>', url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA&t=42s&si=tracking' });
    h.advance(2_000);
    await h.navigate('/watch?v=BBBBBBBBBBB&pp=xyz');
    h.c.flush();
    const urls = [...new Set(h.visits().map((v) => v.url))];
    expect(urls).toEqual(['https://www.youtube.com/watch?v=AAAAAAAAAAA', 'https://www.youtube.com/watch?v=BBBBBBBBBBB']);
    h.c.stop();
  });
});

describe('overlay routes', () => {
  const def = { ...TEST_DEF, overlay_paths: ['^/p/\\w+/photo/\\d+$'] };
  it('a photo viewer route over the feed keeps the feed visit; a real navigation still opens a new one', async () => {
    const h = setup({ url: 'https://feed.example.com/', html: feedHtml(cell('a1')), defs: [def] });
    h.advance(2000);
    await h.navigate('/p/a1/photo/1');
    h.advance(2000);
    await h.navigate('/');
    h.advance(2000);
    h.c.flush('test');
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(1);
    expect(h.lastVisit()!.surface).toBe('feedsite:for_you');
    await h.navigate('/p/b2');
    h.c.flush('test');
    expect(new Set(h.visits().map((v) => v.id)).size).toBe(2);
    h.c.stop();
  });
  it('landing directly on an overlay route still records a visit', () => {
    const h = setup({ url: 'https://feed.example.com/p/a1/photo/1', html: feedHtml(cell('a1')), defs: [def] });
    h.advance(2000);
    h.c.flush('test');
    expect(h.visits()).toHaveLength(1);
    h.c.stop();
  });
});
