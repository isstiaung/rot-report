// Content script on X, Instagram and HN: reports page-level signals to the
// SW and offers a floating "snap" button that captures a fixture.
import { browser } from 'wxt/browser';
import { FAB_ID, snapshot } from '../lib/snapshot';
import { K, errStr, getSettings, probeMsg, send, siteOf, stripQuery, type Msg } from '../lib/shared';

export default defineContentScript({
  matches: ['https://x.com/*', 'https://*.instagram.com/*', 'https://news.ycombinator.com/*'],
  runAt: 'document_idle',
  main() {
    const site = siteOf(location.hostname);
    const src = `cs:${site}`;
    const P = (id: string) => `cs.${site}.${id}`;

    // ---- hello + messaging round-trip ------------------------------------
    const info = {
      url: stripQuery(location.href),
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      hasIntersectionObserver: typeof IntersectionObserver === 'function',
      hasMutationObserver: typeof MutationObserver === 'function',
      viewport: `${innerWidth}x${innerHeight}`,
      dpr: devicePixelRatio,
      touch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
    };
    void send({ type: 'cs:hello', site, info, sentAt: Date.now() }, src);

    void send(
      probeMsg(P('visibility'), `${site}: document.visibilityState at load`, 'info', `visibilityState=${document.visibilityState}, hasFocus=${document.hasFocus()}`),
      src,
    );

    // ---- observers -------------------------------------------------------
    let ioFired = false;
    let moCount = 0;
    try {
      const io = new IntersectionObserver((entries) => {
        if (!ioFired) {
          ioFired = true;
          const e = entries[0];
          void send(
            probeMsg(P('io'), `${site}: IntersectionObserver callback`, 'pass', `fired; ratio=${e?.intersectionRatio.toFixed(2)} isIntersecting=${e?.isIntersecting}`),
            src,
          );
        }
      });
      const target = document.querySelector('main, article, body > div, body') ?? document.body;
      io.observe(target);
    } catch (e) {
      void send(probeMsg(P('io'), `${site}: IntersectionObserver callback`, 'fail', errStr(e)), src);
    }
    try {
      const mo = new MutationObserver((recs) => (moCount += recs.length));
      mo.observe(document.documentElement, { childList: true, subtree: true, attributes: false });
      setTimeout(() => {
        void send(
          probeMsg(P('mo'), `${site}: MutationObserver`, moCount > 0 ? 'pass' : 'partial', `${moCount} mutation records in the first 10 s${moCount ? '' : ' (page may simply be static)'}`),
          src,
        );
      }, 10_000);
    } catch (e) {
      void send(probeMsg(P('mo'), `${site}: MutationObserver`, 'fail', errStr(e)), src);
    }
    setTimeout(() => {
      if (!ioFired) void send(probeMsg(P('io'), `${site}: IntersectionObserver callback`, 'fail', 'no callback within 10 s'), src);
    }, 10_000);

    // ---- input / focus / visibility counts --------------------------------
    const counts: Record<string, number> = {};
    const bump = (k: string) => (counts[k] = (counts[k] ?? 0) + 1);
    for (const t of ['pointerdown', 'touchstart', 'scroll', 'keydown', 'wheel']) {
      window.addEventListener(t, () => bump(t), { capture: true, passive: true });
    }
    const flush = (reason: string) => {
      if (!Object.keys(counts).length) return;
      const copy = { ...counts };
      for (const k of Object.keys(counts)) delete counts[k];
      void send({ type: 'cs:counts', site, counts: copy, reason }, src);
    };
    const edge = (type: string) => {
      bump(type);
      void send({ type: 'event', src, evType: type, data: { visibilityState: document.visibilityState, hasFocus: document.hasFocus() } }, src);
    };
    document.addEventListener('visibilitychange', () => {
      edge('visibilitychange');
      if (document.visibilityState === 'hidden') flush('hidden');
    });
    window.addEventListener('focus', () => edge('focus'));
    window.addEventListener('blur', () => edge('blur'));
    window.addEventListener('pagehide', () => flush('pagehide'));
    setInterval(() => flush('interval'), 15_000);

    // ---- fixture capture ---------------------------------------------------
    async function capture(trigger: string): Promise<{ ok: boolean; detail: string }> {
      try {
        const { scrub } = await getSettings();
        const t0 = performance.now();
        const snap = snapshot(document, window, scrub);
        const ms = Math.round(performance.now() - t0);
        void send(
          probeMsg('fixture.capture', 'Fixture snapshot built in content script', 'pass', `${snap.filename}: ${Math.round(snap.html.length / 1024)} KB in ${ms} ms, scrub=${scrub}, trigger=${trigger}`, true),
          src,
        );
        const msg: Msg = { type: 'fixture', site, filename: snap.filename, html: snap.html, meta: snap.meta };
        const r = await send<{ ok: boolean; id: string; tabOpened: boolean; error?: string }>(msg, src);
        if (!r) return { ok: false, detail: 'sendMessage to SW failed (see results page "fallback")' };
        if (!r.ok) return { ok: false, detail: `SW could not store: ${r.error ?? 'unknown'}` };
        return {
          ok: true,
          detail: r.tabOpened ? `Captured ${snap.filename}. A download tab was opened.` : `Captured ${snap.filename}. Stored; download it from the results page.`,
        };
      } catch (e) {
        void send(probeMsg('fixture.capture', 'Fixture snapshot built in content script', 'fail', errStr(e), true), src);
        return { ok: false, detail: errStr(e) };
      }
    }

    browser.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
      const msg = raw as Msg;
      if (msg.type !== 'capture') return;
      capture('popup').then(sendResponse);
      return true;
    });

    // ---- floating button ---------------------------------------------------
    let fab: HTMLElement | null = null;
    function toast(text: string, ok: boolean) {
      const t = document.createElement('div');
      t.textContent = text;
      t.setAttribute('data-info-diet-probe', 'toast');
      t.setAttribute(
        'style',
        `position:fixed;left:8px;right:8px;bottom:136px;z-index:2147483647;padding:10px 12px;border-radius:8px;font:14px/1.3 system-ui,sans-serif;color:#fff;background:${ok ? '#1b5e20' : '#b71c1c'};box-shadow:0 2px 8px rgba(0,0,0,.4)`,
      );
      document.documentElement.appendChild(t);
      setTimeout(() => t.remove(), 4000);
    }
    function mountFab() {
      if (fab || document.getElementById(FAB_ID)) return;
      const b = document.createElement('button');
      b.id = FAB_ID;
      b.setAttribute('data-info-diet-probe', 'fab');
      b.type = 'button';
      b.textContent = 'snap';
      b.title = 'info-diet probe: capture fixture';
      b.setAttribute(
        'style',
        'position:fixed;left:8px;bottom:84px;z-index:2147483647;width:52px;height:36px;border-radius:18px;border:1px solid #fff;background:rgba(80,0,160,.85);color:#fff;font:600 13px system-ui,sans-serif;opacity:.85;padding:0;touch-action:manipulation',
      );
      b.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        b.textContent = '...';
        const r = await capture('fab');
        b.textContent = 'snap';
        toast(r.detail, r.ok);
      });
      document.documentElement.appendChild(b);
      fab = b;
    }
    function unmountFab() {
      fab?.remove();
      fab = null;
    }
    void getSettings().then((s) => (s.fabEnabled ? mountFab() : undefined));
    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[K.settings]) return;
      void getSettings().then((s) => (s.fabEnabled ? mountFab() : unmountFab()));
    });
  },
});
