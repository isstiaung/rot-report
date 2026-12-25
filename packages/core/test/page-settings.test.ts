import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { analyzePage, countWords, scrollPct } from '../src/page';
import { DEFAULT_THRESHOLDS, resolveSettings, textPolicyFor } from '../src/settings';
import { semverLte } from '../src/version';

function load(url: string, html: string) {
  const win = new Window({ url, width: 800, height: 600 });
  win.document.write(html);
  return { win, doc: win.document as unknown as Document, url: new URL(url) };
}
const para = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `w${i}`).join(' ')}</p>`;

describe('page heuristics', () => {
  it('counts words, CJK as two characters per word', () => {
    expect(countWords("It's a well-known fact, 3.5 times.")).toBe(6);
    expect(countWords('日本語の文章です')).toBe(4);
  });

  it('article by og:type, JSON-LD, <article> length or paragraph mass; else other', () => {
    const cases: Array<[string, string, string]> = [
      ['https://a.example.com/x', '<head><meta property="og:type" content="article"></head><body><p>hi</p></body>', 'article'],
      ['https://a.example.com/x', '<head><script type="application/ld+json">[{"@type":["BlogPosting"]}]</script></head><body></body>', 'article'],
      ['https://a.example.com/x', `<body><article>${para(300)}</article></body>`, 'article'],
      ['https://a.example.com/x', `<body><main>${para(200)}${para(200)}</main></body>`, 'article'],
      ['https://a.example.com/x', `<body><main>${para(100)}</main></body>`, 'other'],
      ['https://a.example.com/x', '<head><meta property="og:type" content="video.other"></head><body></body>', 'video'],
      ['https://www.google.com/search?q=x', '<body></body>', 'search'],
      ['https://shop.example.com/find?q=shoes', '<body></body>', 'search'],
      ['https://en.wikipedia.org/wiki/Cat', `<body><main>${para(500)}</main></body>`, 'reference'],
      ['https://docs.example.com/guide', `<body><main>${para(500)}</main></body>`, 'reference'],
    ];
    for (const [url, html, want] of cases) {
      const p = load(url, `<!DOCTYPE html><html>${html}</html>`);
      expect(analyzePage(p.doc, p.url).pageType, `${url} ${html.slice(0, 60)}`).toBe(want);
    }
  });

  it('search pages on any site: common parameter names and paths, or a parameter whose value the title repeats', () => {
    const cases: Array<[string, string, string]> = [
      ['https://video.example/results?search_query=made+up', 'made up - Video', 'search'],
      ['https://shop.example/s?k=blue+widgets', 'Shop: blue widgets', 'search'],
      ['https://shop.example/sch/i.html?_nkw=widgets', 'Widgets for sale', 'search'],
      ['https://wiki.example/w/index.php?search=widgets', 'Search results', 'search'],
      ['https://a.example/list?keyword=widgets', 'List', 'search'],
      ['https://a.example/list?keywords=widgets', 'List', 'search'],
      ['https://a.example/list?term=widgets', 'List', 'search'],
      ['https://shop.example/s?field=anything', 'Shop', 'search'],
      ['https://video.example/results/?sp=x', 'Video', 'search'],
      // No known name or path: the title repeats what was typed.
      ['https://blog.example/?s=Made+Up+Topic', 'You searched for made up topic - Blog', 'search'],
      ['https://lib.example/find?text=rare%20%20words', 'Results for “Rare words”', 'search'],
      // Not searches: where the link came from, a value under three characters, a plain path, a value the title lacks.
      ['https://blog.example/post?utm_source=newsletter', 'Our newsletter is back', 'other'],
      ['https://blog.example/post?ref=home', 'Home truths', 'other'],
      ['https://blog.example/post?p=on', 'On writing', 'other'],
      ['https://blog.example/s/a-post', 'A post', 'other'],
      ['https://sport.example/results', 'Results', 'other'],
      ['https://blog.example/post?id=77812', 'A post', 'other'],
    ];
    for (const [url, title, want] of cases) {
      const p = load(url, `<!DOCTYPE html><html><head><title>${title}</title></head><body></body></html>`);
      expect(analyzePage(p.doc, p.url).pageType, url).toBe(want);
    }
  });

  it('word count ignores nav, aside, footer and scripts', () => {
    const p = load('https://a.example.com/x', `<!DOCTYPE html><html><body><main><nav>${para(50)}</nav>${para(120)}<aside>${para(40)}</aside><script>var a = 1 2 3</script><footer>${para(9)}</footer></main></body></html>`);
    expect(analyzePage(p.doc, p.url).wordCount).toBe(120);
  });

  it('title, excerpt from meta description then paragraphs, published_at from meta', () => {
    const p = load('https://a.example.com/x', `<!DOCTYPE html><html><head><title> The  Title </title><meta name="description" content="Desc."><meta name="date" content="2026-05-06T07:08:09+02:00"></head><body><article><p>${'A sentence that is long enough to count as a paragraph. '.repeat(2)}</p><p>short</p></article></body></html>`);
    const info = analyzePage(p.doc, p.url);
    expect(info.title).toBe('The Title');
    expect(info.excerpt.startsWith('Desc. A sentence that')).toBe(true);
    expect(info.excerpt).not.toContain('short');
    expect(info.publishedAt).toBe('2026-05-06T05:08:09.000Z');
  });

  it('scroll depth of the document and of an article body', () => {
    const p = load('https://a.example.com/x', '<!DOCTYPE html><html><body><article id="a"></article></body></html>');
    const de = p.doc.documentElement;
    Object.defineProperty(de, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(p.win, 'scrollY', { value: 900, configurable: true });
    expect(scrollPct(p.win as unknown as globalThis.Window, p.doc, null)).toBe(50);
    const art = p.doc.getElementById('a')!;
    art.getBoundingClientRect = () => ({ top: -700, height: 2000, bottom: 1300, left: 0, right: 0, width: 800, x: 0, y: -700, toJSON() {} }) as DOMRect;
    // article starts at 200 px; bottom of the viewport is at 1500 px → 65 % of 2000
    expect(scrollPct(p.win as unknown as globalThis.Window, p.doc, art)).toBe(65);
  });
});

describe('settings', () => {
  it('fills defaults and ignores invalid values', () => {
    const s = resolveSettings({ thresholds: { idle_ms: 10_000, wpm: -5 as number, seen_visible_frac: 0.3 } });
    expect(s.thresholds).toEqual({ ...DEFAULT_THRESHOLDS, idle_ms: 10_000, seen_visible_frac: 0.3 });
    expect(s.item).toEqual({ visibleFrac: 0.3, seenAfterMs: 1000 });
    expect(s.read.minWords).toBe(100);
    expect(resolveSettings(undefined).thresholds).toEqual(DEFAULT_THRESHOLDS);
  });

  it('caps can be lowered, never raised above 4000/500/300', () => {
    expect(resolveSettings({ caps: { item_text: 9999, excerpt: 100, title: 1000 } }).caps).toEqual({ itemText: 4000, excerpt: 100, title: 300 });
  });

  it('text policy: domain (or parent) override > adapter/article full > default', () => {
    const s = resolveSettings({ text_policy: { default: 'none', domains: { 'nytimes.com': 'title_only', 'www.x.com': 'none', bogus: 'all' as never } } });
    expect(textPolicyFor(s, 'cooking.nytimes.com', { adapter: false, article: true })).toBe('title_only');
    expect(textPolicyFor(s, 'x.com', { adapter: true, article: false })).toBe('none');
    expect(textPolicyFor(s, 'blog.example.org', { adapter: false, article: true })).toBe('full');
    expect(textPolicyFor(s, 'tool.example.org', { adapter: false, article: false })).toBe('none');
    expect(textPolicyFor(resolveSettings({}), 'tool.example.org', { adapter: false, article: false })).toBe('title_only');
  });

  it('semver compare for min_core', () => {
    expect(semverLte('0.1.0', '0.1.0')).toBe(true);
    expect(semverLte('0.2.0', '0.10.0')).toBe(true);
    expect(semverLte('1.0.0', '0.9.9')).toBe(false);
  });
});
