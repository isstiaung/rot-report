// 0.1.7: the collector must never copy or re-run the page, and must not do heavy work on busy pages.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzePage, readableText } from '../src/page';
import { cell, feedHtml, setup } from './helpers/page';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const busyHtml = `<!DOCTYPE html><html><head><title>Watch</title></head><body><div id="content">
  <video autoplay muted loop src="https://cdn.example/v.mp4"></video><img src="https://cdn.example/a.png">
  <my-widget>widget</my-widget><nav>menu</nav><p>${words(60)}</p></div></body></html>`;

describe('page analysis never copies the page', () => {
  it('reads text without cloning any node (a clone of <video autoplay> would play, a custom element would re-run)', () => {
    const win = new Window({ url: 'https://video.example/watch' });
    win.document.write(busyHtml);
    const doc = win.document as unknown as Document;
    const clone = vi.spyOn(win.Node.prototype as unknown as Node, 'cloneNode');
    const before = doc.getElementsByTagName('*').length;
    const info = analyzePage(doc, new URL('https://video.example/watch'));
    expect(clone).not.toHaveBeenCalled();
    expect(doc.getElementsByTagName('*').length).toBe(before);
    expect(doc.querySelectorAll('video')).toHaveLength(1);
    expect(info.wordCount).toBeGreaterThanOrEqual(60);
  });

  it('still leaves out navigation, scripts and hidden text', () => {
    const win = new Window();
    win.document.write('<main><nav>menu items</nav><p>kept text</p><script>var x</script><div hidden>secret</div><span aria-hidden="true">icon</span></main>');
    expect(readableText(win.document.querySelector('main') as unknown as Element)).toBe('kept text');
  });
});

describe('what the reader types is never read', () => {
  const draft = `My private draft about a made-up subject, long enough to count as a paragraph. ${words(400)}`;
  const editors: Array<[string, string]> = [
    ['a contenteditable div outside any form', `<div contenteditable="true"><p>${draft}</p></div>`],
    ['contenteditable with no value', `<div contenteditable><p>${draft}</p></div>`],
    ['contenteditable in capitals', `<div contenteditable="TRUE"><p>${draft}</p></div>`],
    ['plaintext-only', `<div contenteditable="plaintext-only">${draft}</div>`],
    ['role=textbox', `<div role="textbox"><p>${draft}</p></div>`],
    ['a fixed chip inside an editor', `<div contenteditable="true"><span contenteditable="false"><p>${draft}</p></span></div>`],
    ['a form', `<form><div><p>${draft}</p></div></form>`],
  ];

  it.each(editors)('%s: not in the excerpt, the word count or the page type', (_name, editor) => {
    const win = new Window({ url: 'https://notes.example/new' });
    win.document.write(`<!DOCTYPE html><html><head><title>New note</title></head><body><main><p>${words(60)}</p>${editor}</main></body></html>`);
    const doc = win.document as unknown as Document;
    const info = analyzePage(doc, new URL('https://notes.example/new'));
    expect(info.excerpt).not.toContain('private draft');
    expect(info.excerpt).toContain('word0 word1');
    expect(info.wordCount).toBe(60);
    // 400 typed words must not make the page an article either (that would keep an excerpt by default).
    expect(info.pageType).toBe('other');
    expect(readableText(doc.querySelector('main') as unknown as Element)).not.toContain('private draft');
  });

  it('a page that is one big editor gives no text at all, and its typed heading is not the title', () => {
    const win = new Window({ url: 'https://notes.example/new' });
    win.document.write(`<!DOCTYPE html><html><head></head><body contenteditable="true"><main><h1>My private heading</h1><p>${draft}</p></main></body></html>`);
    const info = analyzePage(win.document as unknown as Document, new URL('https://notes.example/new'));
    expect(info).toMatchObject({ title: '', excerpt: '', wordCount: 0, pageType: 'other' });
  });

  it('the collector records such a page without the draft', () => {
    const h = setup({
      url: 'https://notes.example/new',
      html: `<!DOCTYPE html><html><head><title>New note</title></head><body><main><p>${words(60)}</p><div contenteditable="true"><p>${draft}</p></div></main></body></html>`,
      defs: [],
      settings: { text_policy: { default: 'full' } } as never,
    });
    h.c.flush('t');
    const v = h.lastVisit()!;
    expect(v.excerpt).not.toContain('private draft');
    expect(v.word_count).toBe(60);
    h.c.stop();
  });
});

describe('work on busy pages', () => {
  it('a heartbeat on a long feed looks only at the items that changed, and does not build time-zone formatters for each', () => {
    const ids = Array.from({ length: 40 }, (_, i) => `p${i}`);
    const h = setup({ html: feedHtml(ids.map((id) => cell(id)).join('')) });
    const cells = Array.from(h.doc.querySelectorAll('.cell'));
    for (const el of cells) h.see(el, 300);
    h.advance(3_000);
    // All 40 were seen; 39 scroll away, one stays on screen.
    for (const el of cells.slice(1)) h.see(el, 0);
    h.input();
    h.advance(15_000);
    expect(h.items().filter((i) => i.dwell_ms > 0).map((i) => i.platform_item_id)).toEqual(expect.arrayContaining(ids));
    // From here on only p0 changes. A record that is rebuilt is compared with the one last sent by a key joined
    // with U+0001: count those joins, and the formatters.
    const join = vi.spyOn(Array.prototype, 'join');
    const formatters = vi.spyOn(Intl, 'DateTimeFormat');
    const sent = h.items().length;
    for (let i = 0; i < 4; i++) {
      h.input();
      h.advance(15_000);
    }
    const rebuilt = join.mock.calls.filter(([sep]) => sep === '\u0001').length;
    const built = formatters.mock.calls.length;
    join.mockRestore();
    formatters.mockRestore();
    expect(h.items().slice(sent).map((i) => i.platform_item_id)).toEqual(['p0', 'p0', 'p0', 'p0']);
    expect(rebuilt).toBe(4);
    // The zone is asked for again once in this minute (two formatters), not twice for every item of every heartbeat.
    expect(built).toBeLessThanOrEqual(2);
    // Leaving the page still looks at every item, so nothing is left unsent.
    h.c.stop();
    expect(h.lastItem('p0')!.dwell_ms).toBeGreaterThan(60_000);
  });

  it('a history update only checks the URL: no forced record', () => {
    const h = setup({ url: 'https://video.example/watch', html: busyHtml });
    const n = h.visits().length;
    for (let i = 0; i < 20; i++) h.c.flush('route');
    expect(h.visits()).toHaveLength(n);
    h.c.stop();
  });

  it('analyses a constantly changing page at most once a minute, and not while hidden', () => {
    const h = setup({ url: 'https://video.example/watch', html: busyHtml });
    const qsa = vi.spyOn(h.doc, 'querySelectorAll');
    const analyses = () => qsa.mock.calls.filter(([sel]) => sel === 'article').length;
    const churn = () => h.doc.getElementById('content')!.setAttribute('data-t', String(Math.random()));
    for (let i = 0; i < 24; i++) {
      churn();
      h.input();
      h.advance(5_000); // 2 minutes of constant change while watched
    }
    expect(analyses()).toBeLessThanOrEqual(3);
    h.setVisible(false);
    const hidden = analyses();
    for (let i = 0; i < 24; i++) {
      churn();
      h.advance(5_000);
    }
    expect(analyses()).toBe(hidden);
    h.c.stop();
  });
});
