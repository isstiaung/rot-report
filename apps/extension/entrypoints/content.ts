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
    // Some frames get no extension messaging (sandboxed frames such as claude.ai's artifact viewer, or a page left
    // over from before the extension was reloaded). Nothing can be recorded there: do nothing, quietly.
    if (!browser.runtime?.id || !browser.runtime.onMessage) return;
    // Private windows are measured like any other when Brave's "Allow in Private" is on for the extension
    // (off by default: then the browser never runs this script there).
    // Answer the service worker's "is a live copy here?" ping, so re-injection after an update skips this tab.
    const onPing = (raw: unknown, _sender: unknown, sendResponse: (r: unknown) => void) => {
      if ((raw as { type?: string } | undefined)?.type !== PING || ctx.isInvalid) return undefined;
      sendResponse({ pong: true });
      return undefined;
    };
    browser.runtime.onMessage.addListener(onPing as never);
    // Runs once the extension is reloaded or removed, when this page's script is orphaned and `browser.runtime` can be
    // gone entirely: optional chaining, so cleanup never throws.
    ctx.onInvalidated(() => browser.runtime?.onMessage?.removeListener(onPing as never));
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

const send = (msg: ToSw): Promise<any> =>
  browser.runtime?.id ? browser.runtime.sendMessage(msg) : Promise.reject(new Error('extension context unavailable'));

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
  /** Sends queued records to the worker; resolves once it has them. */
  const flushQueue = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!queue.length || ctx.isInvalid) return Promise.resolve();
    const records = queue;
    queue = [];
    const page = { url: location.href, title: document.title, visible: document.visibilityState === 'visible' };
    return send({ type: 'records', records, page }).then(
      () => undefined,
      (e) => {
        // The worker may be restarting; put them back once and try on the next flush.
        if (!ctx.isInvalid) queue = records.concat(queue).slice(-2000);
        throw e;
      },
    );
  };
  const flushQuietly = () => void flushQueue().catch(() => {});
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
          flushQuietly();
        });
      }
    } else timer ??= setTimeout(flushQuietly, 1000);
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
    flushQuietly();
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
  // The extension may have been reloaded or removed while booting (the awaits above): this script is orphaned then,
  // and its extension APIs can be undefined. Stop here instead of throwing on them.
  if (ctx.isInvalid || !browser.runtime?.onMessage || !browser.storage?.onChanged) {
    stop();
    return;
  }

  // ---- messages from the service worker (full mode) ------------------------------------------
  browser.runtime.onMessage.addListener((raw: unknown, _sender: unknown, sendResponse: (r: unknown) => void) => {
    const m = raw as ToContent;
    // A bookmark from Quiet Feed, via the worker: answer ok only once the save is recorded and with the worker.
    if (m?.type === 'recordSave') {
      if (!collector?.recordSave({ item_id: m.item_id, url: m.url, at: m.at })) {
        sendResponse({ ok: false, reason: collector ? 'unknown_item' : 'not_recording' });
        return undefined;
      }
      flushQueue().then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false, reason: 'not_queued' }),
      );
      return true;
    }
    // Quiet Feed's Undo of that save: the same, for the withdrawn save. 'unknown_item' also covers "not saved here".
    if (m?.type === 'recordUnsave') {
      if (!collector?.recordUnsave({ item_id: m.item_id, at: m.at })) {
        sendResponse({ ok: false, reason: collector ? 'unknown_item' : 'not_recording' });
        return undefined;
      }
      flushQueue().then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false, reason: 'not_queued' }),
      );
      return true;
    }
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
  addEventListener('pagehide', () => queueMicrotask(flushQuietly));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushQuietly();
  });
  ctx.onInvalidated(() => {
    // Extension reloaded or removed: stop observing; records can no longer be delivered.
    collector?.stop();
    collector = null;
  });
}
