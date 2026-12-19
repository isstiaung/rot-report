// Content script on every http(s) page: runs the core collector and ships its records to the
// service worker. Exclusions are applied inside the collector; obviously excluded hosts are
// skipped here first so they cost nothing.
import { browser } from 'wxt/browser';
import { createCollector, exclusionReason, type CaptureRecord } from '@info-diet/core';
import { bundledHooks } from '../../../sites/index';
import { openerFromClick } from '../lib/opener';
import { PING } from '../lib/reinject';
import type { Bootstrap, ToContent, ToSw } from '../lib/types';

/** Reasons that depend only on the host: an SPA route change can't make these pages recordable. */
const HOST_REASONS = new Set(['invalid', 'scheme', 'local', 'default_host', 'user_host', 'sensitive_host']);

type Collector = ReturnType<typeof createCollector>;

export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  // Don't announce the extension (and its id) to the page with window.postMessage.
  noScriptStartedPostMessage: true,
  main(ctx) {
    // Private windows are measured like any other when Brave's "Allow in Private" is on for the extension
    // (off by default: then the browser never runs this script there).
    // Answer the service worker's "is a live copy here?" ping, so re-injection after an update skips this tab.
    const onPing = (raw: unknown, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if ((raw as { type?: string } | undefined)?.type !== PING || ctx.isInvalid) return undefined;
      sendResponse({ pong: true });
      return undefined;
    };
    browser.runtime.onMessage.addListener(onPing as never);
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(onPing as never));
    // "Pair this browser" on a Rot Report dashboard. The worker takes the server address from this page's origin and
    // only opens the extension's settings for the user to confirm; it never pairs on its own.
    const onPairOffer = () => {
      const el = document.getElementById('rr-pair-offer');
      const code = el?.getAttribute('data-code');
      if (!code || ctx.isInvalid) return;
      void send({ type: 'pairOffer', code, deviceName: el?.getAttribute('data-name') ?? undefined }).catch(() => {});
    };
    document.addEventListener('rotreport:pair-offer', onPairOffer);
    ctx.onInvalidated(() => document.removeEventListener('rotreport:pair-offer', onPairOffer));
    const early = exclusionReason(location.href);
    if (early && HOST_REASONS.has(early)) return;
    void run(ctx);
  },
});

const send = (msg: ToSw): Promise<any> => browser.runtime.sendMessage(msg);

async function run(ctx: { isInvalid: boolean; onInvalidated(cb: () => void): void }): Promise<void> {
  // A prerendered page isn't being looked at yet: wait until it is shown.
  if ((document as { prerendering?: boolean }).prerendering) {
    await new Promise<void>((r) => document.addEventListener('prerenderingchange', () => r(), { once: true }));
  }

  let collector: Collector | null = null;
  let boot: Bootstrap | null = null;

  // ---- record shipping ------------------------------------------------------------
  let queue: CaptureRecord[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flushQueue = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!queue.length || ctx.isInvalid) return;
    const records = queue;
    queue = [];
    const page = { url: location.href, title: document.title, visible: document.visibilityState === 'visible' };
    send({ type: 'records', records, page }).catch(() => {
      // The worker may be restarting; put them back once and try on the next flush.
      if (!ctx.isInvalid) queue = records.concat(queue).slice(-2000);
    });
  };
  let microtask = false;
  const sink = (r: CaptureRecord) => {
    queue.push(r);
    if (document.visibilityState === 'hidden') {
      // Hidden or unloading: there may be no "later". The collector emits a visit, its items and
      // spans synchronously in one go, so send them together right after it returns.
      if (!microtask) {
        microtask = true;
        queueMicrotask(() => {
          microtask = false;
          flushQueue();
        });
      }
    } else timer ??= setTimeout(flushQueue, 1000);
  };

  // ---- start / stop -------------------------------------------------------------------
  const start = (b: Bootstrap) => {
    boot = b;
    collector = createCollector({
      source: 'extension',
      deviceId: b.deviceId,
      sink,
      settings: b.settings,
      definitions: b.definitions,
      hints: b.hints,
      hooks: bundledHooks,
    });
    collector.start();
  };
  const stop = () => {
    collector?.stop();
    collector = null;
    flushQueue();
  };

  const tryBoot = async (): Promise<boolean> => {
    if (collector) return true;
    let b: Bootstrap | { paired: false } | undefined;
    for (let i = 0; i < 3 && !b; i++) {
      try {
        b = await send({ type: 'bootstrap' });
      } catch {
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    if (!b?.paired || ctx.isInvalid) return false;
    start(b);
    return true;
  };

  await tryBoot();

  // ---- messages from the service worker (full mode) ------------------------------------------
  browser.runtime.onMessage.addListener((raw: unknown) => {
    const m = raw as ToContent;
    if (m?.type === 'hints') collector?.setHints(m.hints);
    if (m?.type === 'route') collector?.flush('route');
    else if (m?.type === 'settings') collector?.updateSettings(m.settings);
    else if (m?.type === 'definitions') collector?.updateDefinitions(m.definitions);
    else if (m?.type === 'stop') stop();
    return undefined;
  });

  // ---- storage changes: pairing, disconnect, new settings/definitions (both modes) ------------------
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || ctx.isInvalid) return;
    if ('config' in changes) {
      if (changes.config?.newValue) void tryBoot();
      else stop();
    }
    if ('bootRev' in changes && collector) {
      void send({ type: 'bootstrap' })
        .then((b: Bootstrap | { paired: false }) => {
          if (!b?.paired || !collector) return;
          if (JSON.stringify(b.settings) !== JSON.stringify(boot?.settings)) collector.updateSettings(b.settings);
          if (JSON.stringify(b.definitions) !== JSON.stringify(boot?.definitions)) collector.updateDefinitions(b.definitions);
          boot = b;
        })
        .catch(() => {});
    }
  });

  // ---- link clicks inside feed items → the opened page inherits the item's arrival --------------
  document.addEventListener(
    'click',
    (e) => {
      if (!collector || !boot) return;
      const hit = openerFromClick(e.target, boot.definitions, collector, bundledHooks);
      if (hit) void send({ type: 'itemOpen', openerItem: hit.openerItem, href: hit.href }).catch(() => {});
    },
    { capture: true },
  );
  document.addEventListener(
    'auxclick',
    (e) => {
      if (!collector || !boot || e.button !== 1) return;
      const hit = openerFromClick(e.target, boot.definitions, collector, bundledHooks);
      if (hit) void send({ type: 'itemOpen', openerItem: hit.openerItem, href: hit.href }).catch(() => {});
    },
    { capture: true },
  );

  // ---- leaving the page -------------------------------------------------------------------------
  // The collector ends the visit on pagehide itself; anything still queued goes out with it.
  addEventListener('pagehide', () => queueMicrotask(flushQueue));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushQueue();
  });
  ctx.onInvalidated(() => {
    // Extension reloaded or removed: stop observing; records can no longer be delivered.
    collector?.stop();
    collector = null;
  });
}
