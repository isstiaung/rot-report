// Service worker. Listeners are registered synchronously at startup (MV3 requirement); every
// optional API is guarded so the worker still runs where Brave Nightly on Android lacks one.
import { browser } from 'wxt/browser';
import { Engine, REFRESH_ALARM, SYNC_ALARM } from '../lib/engine';
import { QUIET_FEED_ID } from '../lib/bookmarks';
import { errStr } from '../lib/http';
import { pingWith, reinjectContentScripts } from '../lib/reinject';
import type { ActionResult, ToContent, ToSw } from '../lib/types';

export default defineBackground({
  type: 'module',
  main() {
    const engine = new Engine();
    const b = browser as unknown as Record<string, any>;
    const guard = (fn: () => unknown) => {
      try {
        fn();
      } catch {
        /* API missing on this platform */
      }
    };

    // ---- messages from content scripts and pages ----------------------------------
    browser.runtime.onMessage.addListener((raw: unknown, sender: any, sendResponse: (r: unknown) => void) => {
      const msg = raw as ToSw;
      // Pairing, tags, sync and disconnect come only from the extension's own pages (popup,
      // options), never from a content script running inside a web page.
      const fromExtensionPage = typeof sender?.url === 'string' && sender.url.startsWith(browser.runtime.getURL('/'));
      const pageOnly = new Set(['syncNow', 'pair', 'disconnect', 'tag', 'currentTab', 'refresh']);
      if (pageOnly.has(msg?.type) && !fromExtensionPage) {
        sendResponse({ ok: false, error: 'not allowed from a web page' });
        return false;
      }
      const handle = async (): Promise<unknown> => {
        switch (msg?.type) {
          case 'bootstrap':
            // A content script that is starting: an older copy still running in that frame steps aside (lib/context.ts).
            if (typeof msg.script === 'string' && sender?.tab?.id !== undefined)
              void b.tabs?.sendMessage?.(sender.tab.id, { type: 'started', script: msg.script } satisfies ToContent, { frameId: sender.frameId ?? 0 })?.catch(() => {});
            return engine.bootstrap(sender);
          case 'records':
            if (msg.page?.visible) void engine.noteWebPage(msg.page.url, msg.page.title, sender?.tab?.id);
            return engine.ingest(msg.records ?? [], sender);
          case 'itemOpen':
            await engine.itemOpen(msg.openerItem, msg.href, sender);
            return { ok: true };
          case 'syncNow': {
            // Upload, then pull settings + definitions: this also notices a revoked token when
            // nothing is waiting to upload.
            const out = await engine.sync(true);
            await engine.refresh(true);
            return { ok: out?.kind === 'ok' || (out?.kind === 'skipped' && out.reason === 'empty'), outcome: out } satisfies ActionResult;
          }
          case 'pair':
            return engine.pair(msg.serverUrl, msg.code, msg.deviceName);
          case 'pairOffer':
            return engine.offerPairing(sender, msg.code, msg.deviceName);
          case 'disconnect':
            return engine.disconnect();
          case 'tag':
            return engine.tag(msg.target_type, msg.target, msg.valued);
          case 'currentTab':
            return engine.currentTab();
          case 'refresh':
            await engine.refresh(true);
            return { ok: true };
          default:
            return undefined;
        }
      };
      handle().then(sendResponse, (e) => sendResponse({ ok: false, error: errStr(e) }));
      return true; // async response
    });

    // ---- bookmarks from Quiet Feed: saves and their Undo (only its extension id; externally_connectable blocks web pages) ----
    guard(() =>
      b.runtime.onMessageExternal.addListener((raw: unknown, sender: any, sendResponse: (r: unknown) => void) => {
        if (sender?.id !== QUIET_FEED_ID) return false;
        engine.externalMessage(raw).then(sendResponse, () => sendResponse({ ok: false, reason: 'error' }));
        return true;
      }),
    );

    // ---- tabs, windows, navigation, idle (full mode) --------------------------------
    guard(() =>
      b.windows.onFocusChanged.addListener((windowId: number) => void engine.onFocusChanged(windowId)),
    );
    guard(() => b.tabs.onActivated.addListener((info: { tabId: number; windowId: number }) => void engine.onTabActivated(info)));
    guard(() =>
      b.tabs.onUpdated.addListener((_id: number, change: { audible?: boolean; url?: string }) => {
        if ('audible' in change) void engine.evaluateMedia();
      }),
    );
    guard(() => b.tabs.onRemoved.addListener((tabId: number) => void engine.onTabRemoved(tabId)));
    guard(() => b.webNavigation.onCommitted.addListener((d: any) => void engine.onCommitted(d)));
    guard(() => b.webNavigation.onCreatedNavigationTarget.addListener((d: any) => void engine.onCreatedNavigationTarget(d)));
    // SPA route changes: the content script's isolated world can't see the page's history.pushState calls,
    // so nudge it the moment the browser reports one (its own Navigation API listener + 1 s poll stay as fallback).
    guard(() =>
      b.webNavigation.onHistoryStateUpdated.addListener((d: { tabId: number; frameId: number }) => {
        if (d.frameId !== 0) return;
        void Promise.resolve(b.tabs.sendMessage(d.tabId, { type: 'route' })).catch(() => {});
      }),
    );
    guard(() => {
      b.idle.setDetectionInterval(60);
      b.idle.onStateChanged.addListener((state: string) => void engine.onIdleState(state));
    });

    // ---- alarms: upload every 30 s, settings + definitions every 6 h --------------------
    guard(() =>
      b.alarms.onAlarm.addListener((a: { name: string }) => {
        if (a.name === SYNC_ALARM) {
          void engine.sync();
          void engine.evaluateMedia(); // also how a background-audio span notices the machine slept
        }
        else if (a.name === REFRESH_ALARM) void engine.refresh(true);
      }),
    );
    const ensureAlarms = async () => {
      if (!b.alarms?.create) return;
      try {
        if (!(await b.alarms.get(SYNC_ALARM))) await b.alarms.create(SYNC_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.5 });
        if (!(await b.alarms.get(REFRESH_ALARM))) await b.alarms.create(REFRESH_ALARM, { periodInMinutes: 360, delayInMinutes: 360 });
      } catch {
        /* reported through capabilities */
      }
    };

    guard(() =>
      browser.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && 'forceContentOnly' in changes) void engine.detectCapabilities();
      }),
    );
    guard(() => browser.runtime.onStartup.addListener(() => void engine.refresh(true)));
    guard(() =>
      browser.runtime.onInstalled.addListener((d: { reason?: string }) => {
        void engine.refresh(true);
        // Open tabs keep orphaned content scripts after an install, update or reload: put fresh ones in.
        if (d?.reason === 'install' || d?.reason === 'update') void reinject();
      }),
    );
    const reinject = async (force = false) => {
      const file = browser.runtime.getManifest().content_scripts?.[0]?.js?.[0];
      if (!file || !b.scripting?.executeScript || !b.tabs?.query) return null;
      return reinjectContentScripts(
        {
          query: (q) => b.tabs.query(q),
          ping: force ? async () => false : pingWith((tabId, msg) => b.tabs.sendMessage(tabId, msg)),
          executeScript: (tabId, f) => b.scripting.executeScript({ target: { tabId }, files: [f] }),
        },
        file,
      );
    };
    // For verify/verify.mjs only (reachable from the worker's own global scope, never from web pages):
    // the test browser can't reload a command-line-loaded extension, so it calls this directly.
    (globalThis as Record<string, unknown>).__rotreportReinject = reinject;

    // ---- every worker start ---------------------------------------------------------
    void (async () => {
      await engine.detectCapabilities();
      await ensureAlarms();
      await engine.deviceId();
      try {
        const w = await b.windows.getLastFocused();
        if (w?.focused) await engine.onFocusChanged(w.id);
      } catch {
        /* no windows API */
      }
      await engine.refresh(false); // only if older than 6 h
      await engine.evaluateMedia();
      void engine.sync();
    })();
  },
});
