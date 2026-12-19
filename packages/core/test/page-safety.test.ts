// 0.1.7: the collector must never copy or re-run the page, and must not do heavy work on busy pages.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzePage, readableText } from '../src/page';
import { setup } from './helpers/page';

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

describe('work on busy pages', () => {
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
