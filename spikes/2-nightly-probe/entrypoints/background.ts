// Service worker: runs the API probes, owns the event log, receives content
// script reports and fixture captures.
import { browser, type Browser } from 'wxt/browser';
import { kvGet, kvPut, putCapture } from '../lib/idb';
import {
  K,
  MAX_EVENTS,
  MAX_SESSIONS,
  errStr,
  getSettings,
  stripQuery,
  type CaptureRecord,
  type LogEvent,
  type Msg,
  type Probe,
  type Status,
  type SwSession,
} from '../lib/shared';

interface AlarmState {
  fires: number;
  lastAt: number;
  maxGapMs: number;
  gapsOver90s: number;
}

interface State {
  probes: Record<string, Probe & { tally?: Record<string, number> }>;
  events: LogEvent[];
  sessions: SwSession[];
  alarmState: AlarmState;
}

type Mutator = (s: State) => void;

export default defineBackground(() => {
  const bootId = Math.random().toString(36).slice(2, 8);
  const startedAt = Date.now();
  const ALARM = 'probe-heartbeat';

  // ---- serialized state writes ------------------------------------------
  let pending: Mutator[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();

  function mutate(fn: Mutator) {
    pending.push(fn);
    if (!timer) timer = setTimeout(() => void flush(), 150);
  }

  function flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const fns = pending;
    pending = [];
    chain = chain.then(async () => {
      if (!fns.length) return;
      const r = await browser.storage.local.get([K.probes, K.events, K.sessions, 'alarmState']);
      const s: State = {
        probes: (r[K.probes] as State['probes']) ?? {},
        events: (r[K.events] as LogEvent[]) ?? [],
        sessions: (r[K.sessions] as SwSession[]) ?? [],
        alarmState: (r.alarmState as AlarmState) ?? { fires: 0, lastAt: 0, maxGapMs: 0, gapsOver90s: 0 },
      };
      for (const fn of fns) {
        try {
          fn(s);
        } catch (e) {
          console.error('mutator failed', e);
        }
      }
      summarizeSessions(s);
      if (s.events.length > MAX_EVENTS) s.events = s.events.slice(-MAX_EVENTS);
      if (s.sessions.length > MAX_SESSIONS) s.sessions = s.sessions.slice(-MAX_SESSIONS);
      await browser.storage.local.set({
        [K.probes]: s.probes,
        [K.events]: s.events,
        [K.sessions]: s.sessions,
        alarmState: s.alarmState,
      });
    }).catch((e) => console.error('flush failed', e));
    return chain;
  }

  function setProbe(
    id: string,
    label: string,
    status: Status,
    details: string,
    opts: { bump?: boolean; tally?: Record<string, number>; onlyIfMissing?: boolean } = {},
  ) {
    mutate((s) => {
      const now = Date.now();
      const prev = s.probes[id];
      if (opts.onlyIfMissing && prev) return;
      const tally = { ...(prev?.tally ?? {}) };
      for (const [k, v] of Object.entries(opts.tally ?? {})) tally[k] = (tally[k] ?? 0) + v;
      s.probes[id] = {
        id,
        label,
        status,
        details,
        firstAt: prev?.firstAt ?? now,
        updatedAt: now,
        count: (prev?.count ?? 0) + (opts.bump ? 1 : 0),
        ...(Object.keys(tally).length ? { tally } : {}),
      };
    });
  }

  function record(type: string, data?: unknown, src = 'sw') {
    mutate((s) => {
      const now = Date.now();
      s.events.push({ t: now, src, type, data });
      let sess = s.sessions.find((x) => x.bootId === bootId);
      if (!sess) {
        sess = { bootId, startedAt, lastSeenAt: now, events: 0, lastEvent: '' };
        s.sessions.push(sess);
      }
      sess.lastSeenAt = now;
      sess.events++;
      sess.lastEvent = type;
    });
  }

  function summarizeSessions(s: State) {
    const lifes = s.sessions.map((x) => Math.round((x.lastSeenAt - x.startedAt) / 1000)).sort((a, b) => a - b);
    if (!lifes.length) return;
    const median = lifes[Math.floor(lifes.length / 2)];
    const max = lifes[lifes.length - 1];
    const prev = s.probes['sw.lifetime'];
    s.probes['sw.lifetime'] = {
      id: 'sw.lifetime',
      label: 'Service worker lifetime (per boot, lower bound)',
      status: 'info',
      details: `${s.sessions.length} SW boots recorded; seconds alive (first to last event): median ${median}s, max ${max}s. Current boot ${bootId} started ${new Date(startedAt).toISOString()}.`,
      firstAt: prev?.firstAt ?? Date.now(),
      updatedAt: Date.now(),
      count: s.sessions.length,
    };
  }

  // Every probe that depends on an event starts as "pending" so the table
  // shows it even if the event never fires on the platform.
  const PENDING: [string, string][] = [
    ['runtime.onInstalled', 'runtime.onInstalled fired'],
    ['runtime.onStartup', 'runtime.onStartup fired (only after a browser restart)'],
    ['tabs.onActivated', 'tabs.onActivated events'],
    ['tabs.onUpdated', 'tabs.onUpdated events'],
    ['windows.onFocusChanged', 'windows.onFocusChanged events'],
    ['webNavigation.onCommitted', 'webNavigation.onCommitted (top frame) events'],
    ['idle.onStateChanged', 'idle.onStateChanged events'],
    ['alarms.onAlarm', 'alarms.onAlarm firings (1-min repeating)'],
    ['page.popup', 'Action popup page loaded'],
    ['page.options', 'Options page loaded'],
    ['page.results', 'Results page loaded'],
    ['cs.x', 'Content script on x.com'],
    ['cs.ig', 'Content script on instagram.com'],
    ['cs.hn', 'Content script on news.ycombinator.com'],
    ['fixture.capture', 'Fixture snapshot built in content script'],
    ['fixture.idb', 'Fixture stored in extension IndexedDB'],
    ['fixture.deliverTab', 'Fixture delivery tab opened (tabs.create)'],
    ['fixture.anchorDownload', 'Fixture download via <a download> on extension page'],
    ['report.copy', 'Copy report to clipboard'],
    ['report.anchorDownload', 'Report download via <a download> on extension page'],
    ['downloads.optional', 'downloads as optional permission (request + download)'],
  ];
  for (const [id, label] of PENDING) setProbe(id, label, 'pending', 'not seen yet', { onlyIfMissing: true });

  record('sw-boot', { bootId });

  // ---- listeners (registered synchronously at top level) -----------------
  function listen(id: string, label: string, reg: () => void) {
    try {
      reg();
    } catch (e) {
      setProbe(id, label, 'fail', `addListener threw: ${errStr(e)}`);
    }
  }

  listen('runtime.onInstalled', 'runtime.onInstalled fired', () =>
    browser.runtime.onInstalled.addListener((d) => {
      setProbe('runtime.onInstalled', 'runtime.onInstalled fired', 'pass', `reason=${d.reason}${d.previousVersion ? ` prev=${d.previousVersion}` : ''}`, { bump: true });
      record('runtime.onInstalled', d);
      // The suite already runs on every SW boot (below), which covers install.
    }),
  );

  listen('runtime.onStartup', 'runtime.onStartup fired (only after a browser restart)', () =>
    browser.runtime.onStartup.addListener(() => {
      setProbe('runtime.onStartup', 'runtime.onStartup fired (only after a browser restart)', 'pass', 'fired', { bump: true });
      record('runtime.onStartup');
    }),
  );

  listen('tabs.onActivated', 'tabs.onActivated events', () =>
    browser.tabs.onActivated.addListener((info) => {
      setProbe('tabs.onActivated', 'tabs.onActivated events', 'pass', `last: tab ${info.tabId} window ${info.windowId}`, { bump: true });
      record('tabs.onActivated', info);
    }),
  );

  listen('tabs.onUpdated', 'tabs.onUpdated events', () =>
    browser.tabs.onUpdated.addListener((tabId, change, tab) => {
      setProbe('tabs.onUpdated', 'tabs.onUpdated events', 'pass', `last: tab ${tabId} keys=${Object.keys(change).join(',')}`, {
        bump: true,
        tally: Object.fromEntries(Object.keys(change).map((k) => [k, 1])),
      });
      if (change.status || change.url) {
        record('tabs.onUpdated', { tabId, status: change.status, url: change.url ? stripQuery(change.url) : undefined, active: tab.active });
      }
    }),
  );

  listen('windows.onFocusChanged', 'windows.onFocusChanged events', () =>
    browser.windows.onFocusChanged.addListener((windowId) => {
      const none = windowId === browser.windows.WINDOW_ID_NONE;
      setProbe('windows.onFocusChanged', 'windows.onFocusChanged events', 'pass', `last: ${none ? 'WINDOW_ID_NONE (browser lost focus)' : `window ${windowId}`}`, {
        bump: true,
        tally: { [none ? 'none' : 'window']: 1 },
      });
      record('windows.onFocusChanged', { windowId, none });
    }),
  );

  listen('webNavigation.onCommitted', 'webNavigation.onCommitted (top frame) events', () =>
    browser.webNavigation.onCommitted.addListener((d) => {
      if (d.frameId !== 0) return;
      setProbe(
        'webNavigation.onCommitted',
        'webNavigation.onCommitted (top frame) events',
        'pass',
        `last: ${d.transitionType} [${d.transitionQualifiers.join(',')}] ${stripQuery(d.url)}`,
        { bump: true, tally: { [d.transitionType]: 1, ...Object.fromEntries(d.transitionQualifiers.map((q) => [`q:${q}`, 1])) } },
      );
      record('webNavigation.onCommitted', {
        tabId: d.tabId,
        url: stripQuery(d.url),
        transitionType: d.transitionType,
        transitionQualifiers: d.transitionQualifiers,
      });
    }),
  );

  listen('idle.onStateChanged', 'idle.onStateChanged events', () =>
    browser.idle.onStateChanged.addListener((state) => {
      setProbe('idle.onStateChanged', 'idle.onStateChanged events', 'pass', `last: ${state}`, { bump: true, tally: { [state]: 1 } });
      record('idle.onStateChanged', { state });
    }),
  );

  listen('alarms.onAlarm', 'alarms.onAlarm firings (1-min repeating)', () =>
    browser.alarms.onAlarm.addListener((a) => {
      const now = Date.now();
      let gap = 0;
      mutate((s) => {
        const st = s.alarmState;
        gap = st.lastAt ? now - st.lastAt : 0;
        st.fires++;
        if (gap > st.maxGapMs) st.maxGapMs = gap;
        if (gap > 90_000) st.gapsOver90s++;
        st.lastAt = now;
        const status: Status = st.gapsOver90s > 0 ? 'partial' : 'pass';
        const prev = s.probes['alarms.onAlarm'];
        s.probes['alarms.onAlarm'] = {
          id: 'alarms.onAlarm',
          label: 'alarms.onAlarm firings (1-min repeating)',
          status,
          details: `fires=${st.fires}, max gap ${Math.round(st.maxGapMs / 1000)}s, gaps >90s: ${st.gapsOver90s} (a gap means the alarm did not fire on time, e.g. screen off / Doze). Last ${new Date(now).toISOString()}.`,
          firstAt: prev?.firstAt ?? now,
          updatedAt: now,
          count: st.fires,
        };
        s.events.push({
          t: now,
          src: 'sw',
          type: 'alarm',
          data: { name: a.name, lateByMs: now - a.scheduledTime, gapSinceLastMs: gap, bootId },
        });
      });
      record('heartbeat', { via: 'alarm', bootId, swAgeS: Math.round((now - startedAt) / 1000) });
    }),
  );

  browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    const msg = raw as Msg;
    handle(msg, sender)
      .then((r) => sendResponse(r ?? { ok: true }))
      .catch((e) => sendResponse({ ok: false, error: errStr(e) }));
    return true;
  });

  async function handle(msg: Msg, sender: Browser.runtime.MessageSender): Promise<unknown> {
    switch (msg.type) {
      case 'probe':
        setProbe(msg.id, msg.label, msg.status, msg.details, { bump: msg.bump });
        record(`probe:${msg.id}`, { status: msg.status, details: msg.details }, sender.tab ? `tab:${sender.tab.id}` : 'page');
        await flush();
        return { ok: true };
      case 'event':
        record(msg.evType, msg.data, msg.src);
        return { ok: true };
      case 'cs:hello': {
        const latency = Date.now() - msg.sentAt;
        const tabInfo = sender.tab ? `sender.tab.id=${sender.tab.id}` : 'sender.tab MISSING';
        setProbe(`cs.${msg.site}`, `Content script on ${msg.site}`, 'pass', `ran on ${String(msg.info.url)}; ${tabInfo}; viewport ${String(msg.info.viewport)}`, { bump: true });
        setProbe(`cs.${msg.site}.sendMessage`, `${msg.site}: content script -> SW runtime.sendMessage`, 'pass', `delivered in ${latency} ms (SW boot ${bootId})`, { bump: true });
        record('cs:hello', { ...msg.info, tabId: sender.tab?.id, latencyMs: latency }, `cs:${msg.site}`);
        await flush();
        return { ok: true, bootId, receivedAt: Date.now() };
      }
      case 'cs:counts': {
        const total = Object.values(msg.counts).reduce((a, b) => a + b, 0);
        setProbe(`cs.${msg.site}.input`, `${msg.site}: input / focus / visibility events seen in page`, total > 0 ? 'pass' : 'pending', `last flush (${msg.reason}): ${JSON.stringify(msg.counts)}; cumulative tally below`, {
          bump: true,
          tally: msg.counts,
        });
        record('cs:counts', { reason: msg.reason, counts: msg.counts }, `cs:${msg.site}`);
        return { ok: true };
      }
      case 'fixture':
        return storeAndDeliver(msg);
      case 'rerun':
        await runSuite('manual');
        await flush();
        return { ok: true };
      case 'fetch-now':
        await runFetch();
        await flush();
        return { ok: true };
      case 'ping':
        record('ping', { latencyMs: Date.now() - msg.sentAt });
        return { ok: true, bootId, startedAt };
      default:
        return { ok: false, error: 'unknown message' };
    }
  }

  async function storeAndDeliver(msg: Extract<Msg, { type: 'fixture' }>) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const rec: CaptureRecord = { ...msg.meta, id, filename: msg.filename, html: msg.html, storedAt: Date.now() };
    let stored = false;
    try {
      await putCapture(rec);
      stored = true;
      setProbe('fixture.idb', 'Fixture stored in extension IndexedDB', 'pass', `${msg.filename} (${Math.round(msg.html.length / 1024)} KB) id=${id}`, { bump: true });
    } catch (e) {
      setProbe('fixture.idb', 'Fixture stored in extension IndexedDB', 'fail', errStr(e), { bump: true });
    }
    record('fixture', { filename: msg.filename, bytes: msg.html.length, stored, layout: msg.meta.layout, scrub: msg.meta.scrub });
    let tabOpened = false;
    if (stored) {
      try {
        await browser.tabs.create({ url: browser.runtime.getURL(`/deliver.html?id=${encodeURIComponent(id)}` as '/deliver.html') });
        tabOpened = true;
        setProbe('fixture.deliverTab', 'Fixture delivery tab opened (tabs.create)', 'pass', `opened deliver.html for ${msg.filename}`, { bump: true });
      } catch (e) {
        setProbe('fixture.deliverTab', 'Fixture delivery tab opened (tabs.create)', 'fail', errStr(e), { bump: true });
      }
    }
    await flush();
    return { ok: stored, id, tabOpened };
  }

  // ---- the probe suite ---------------------------------------------------
  async function step(id: string, label: string, fn: () => Promise<[Status, string]>) {
    try {
      const [status, details] = await fn();
      setProbe(id, label, status, details);
    } catch (e) {
      setProbe(id, label, 'fail', errStr(e));
    }
  }

  async function runFetch() {
    const { fetchUrl } = await getSettings();
    await step('fetch', 'fetch() from service worker to configured URL', async () => {
      if (!fetchUrl) return ['info', 'skipped: no URL configured on the options page'];
      let granted = 'unknown';
      try {
        const origin = new URL(fetchUrl).origin;
        granted = String(await browser.permissions.contains({ origins: [`${origin}/*`] }));
      } catch {
        /* ignore */
      }
      const t0 = Date.now();
      try {
        const r = await fetch(fetchUrl, { cache: 'no-store' });
        return [r.ok ? 'pass' : 'partial', `HTTP ${r.status} in ${Date.now() - t0} ms (host permission granted: ${granted})`];
      } catch (e) {
        try {
          const r2 = await fetch(fetchUrl, { cache: 'no-store', mode: 'no-cors' });
          return ['partial', `cors fetch failed (${errStr(e)}); no-cors got type=${r2.type} (host permission granted: ${granted})`];
        } catch (e2) {
          return ['fail', `${errStr(e)}; no-cors: ${errStr(e2)} (host permission granted: ${granted})`];
        }
      }
    });
  }

  async function runSuite(trigger: string) {
    record('suite-start', { trigger, bootId });

    await step('env', 'Environment', async () => {
      let plat = 'runtime.getPlatformInfo unavailable';
      try {
        const p = await browser.runtime.getPlatformInfo();
        plat = `os=${p.os} arch=${p.arch}`;
      } catch (e) {
        plat = `getPlatformInfo failed: ${errStr(e)}`;
      }
      return ['info', `${plat}; UA=${navigator.userAgent}; manifest v${browser.runtime.getManifest().version}; id=${browser.runtime.id}`];
    });

    await step('storage.local', 'chrome.storage.local write + read', async () => {
      const v = Math.random().toString(36);
      await browser.storage.local.set({ probe_rw: v });
      const r = await browser.storage.local.get('probe_rw');
      return r.probe_rw === v ? ['pass', 'round-trip ok'] : ['fail', `read back ${String(r.probe_rw)}`];
    });

    await step('indexedDB.sw', 'IndexedDB open/write/read from service worker', async () => {
      const v = { n: Math.random(), at: Date.now() };
      await kvPut('probe', v);
      const back = await kvGet<typeof v>('probe');
      return back?.n === v.n ? ['pass', 'round-trip ok'] : ['fail', `read back ${JSON.stringify(back)}`];
    });

    await step('tabs.query', 'tabs.query', async () => {
      const all = await browser.tabs.query({});
      const active = await browser.tabs.query({ active: true, lastFocusedWindow: true });
      const a = active[0];
      return ['pass', `${all.length} tabs; active: ${a ? `id ${a.id} ${a.url ? stripQuery(a.url) : '(no url visible)'}` : 'none'}`];
    });

    await step('windows.getAll', 'windows.getAll', async () => {
      if (!browser.windows) return ['fail', 'chrome.windows is undefined'];
      const ws = await browser.windows.getAll();
      const summary = ws.map((w) => `${w.id}:${w.type}${w.focused ? '*' : ''}${w.incognito ? '(incog)' : ''}`).join(' ');
      let lf = '';
      try {
        const l = await browser.windows.getLastFocused();
        lf = `; lastFocused=${l.id} focused=${l.focused}`;
      } catch (e) {
        lf = `; getLastFocused failed: ${errStr(e)}`;
      }
      return [ws.length ? 'pass' : 'partial', `${ws.length} windows [${summary}]${lf}`];
    });

    await step('webNavigation.api', 'webNavigation API present', async () => {
      if (!browser.webNavigation?.onCommitted) return ['fail', 'chrome.webNavigation is undefined'];
      return ['pass', 'onCommitted exists (see the event probe for real firings)'];
    });

    await step('idle.queryState', 'idle.queryState + setDetectionInterval(15)', async () => {
      if (!browser.idle) return ['fail', 'chrome.idle is undefined'];
      browser.idle.setDetectionInterval(15);
      const st = await browser.idle.queryState(15);
      let auto = '';
      try {
        // Not in every Chrome; probe opportunistically.
        const getAuto = (browser.idle as unknown as { getAutoLockDelay?: () => Promise<number> }).getAutoLockDelay;
        if (getAuto) auto = `; autoLockDelay=${await getAuto()}`;
      } catch {
        /* ignore */
      }
      return ['pass', `state=${st}${auto}`];
    });

    await step('alarms.create', 'alarms.create (1-min repeating)', async () => {
      if (!browser.alarms) return ['fail', 'chrome.alarms is undefined'];
      const existing = await browser.alarms.get(ALARM);
      if (!existing) await browser.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
      const a = await browser.alarms.get(ALARM);
      return a
        ? ['pass', `${existing ? 'already existed' : 'created'}; next at ${new Date(a.scheduledTime).toISOString()} period ${a.periodInMinutes}m`]
        : ['fail', 'alarms.get returned nothing after create'];
    });

    await step('permissions', 'Granted permissions', async () => {
      const p = await browser.permissions.getAll();
      return ['info', `permissions=[${(p.permissions ?? []).join(',')}] origins=[${(p.origins ?? []).join(',')}]`];
    });

    await step('action.api', 'chrome.action API present', async () => {
      if (!browser.action) return ['fail', 'chrome.action is undefined'];
      const popup = await browser.action.getPopup({});
      return ['pass', `popup=${popup}; openPopup ${typeof browser.action.openPopup === 'function' ? 'exists' : 'missing'}`];
    });

    await runFetch();
    record('suite-done', { trigger });
    await flush();
  }

  // Run on every SW boot as well as onInstalled, so results exist even if the
  // lifecycle events never fire on a platform.
  void runSuite('sw-boot');
});
