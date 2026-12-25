// Service-worker logic: buffering, upload scheduling, settings + definitions refresh, pairing,
// tags, and the tab/window/navigation signals the content scripts can't see themselves.
// entrypoints/background.ts wires browser events to the methods here.
import { browser } from 'wxt/browser';
import { deviceTimeZone, exclusionReason, SCHEMA_VERSION, ulid, type CaptureRecord, type FocusSpanRecord } from '@rot-report/core';
import { RecordBuffer } from './buffer';
import { BUNDLED_DEFINITIONS, CORE_VERSION, PUBLIC_KEYS } from './bundled';
import { effectiveDefinitions, loadDefsState, updateDefinitions } from './definitions';
import { apiUrl, authHeaders, errorFrom, errStr, normalizeServerUrl, NOT_A_SERVER, pairFailureMessage, plainNetworkError } from './http';
import { QUIET_FEED_ID, parseExternalSave, parseExternalUnsave, type SaveReply } from './bookmarks';
import { Db } from './idb';
import { localDay, mergeKey, mergeRecord } from './merge';
import { stepMedia, type MediaState } from './media';
import { mapTransition, pageKey } from './nav';
import { rollupAdd, rollupForget, rollupPrune, visitDomains } from './rollup';
import { replacedServer, tooSoon } from './pair-offer';
import { loadSettings, refreshSettings, REFRESH_EVERY_MS, SETTINGS_KEY, type SettingsCache } from './settings';
import { EMPTY_STATUS, getConfig, getStatus, getTags, patchStatus } from './store';
import { syncOnce, type SyncOutcome } from './sync';
import { tombstoneCovers } from './tombstones';
import {
  K,
  type ActionResult,
  type ActiveDefinition,
  type Bootstrap,
  type Capabilities,
  type Config,
  type DeviceSettings,
  type Hints,
  type NavTransition,
  type OpenerItem,
  type SiteDefinition,
  type ToContent,
  type PairOffer,
  type Tombstone,
} from './types';

export const SYNC_ALARM = 'sync';
export const REFRESH_ALARM = 'refresh';
/** Minimum spacing of opportunistic uploads after page activity. */
const ACTIVITY_SYNC_MIN_GAP_MS = 30_000;
const OPENER_TTL_MS = 2 * 60_000;
const NAV_TTL_MS = 2 * 60_000;

type Tab = { id?: number; windowId?: number; url?: string; title?: string; active?: boolean; audible?: boolean; incognito?: boolean };

interface Session {
  focusedWindowId?: number;
  tabNav: Record<string, { transition: NavTransition; url: string; at: number }>;
  tabOpener: Record<string, { openerItem: OpenerItem; at: number }>;
  pendingOpeners: { sourceTabId?: number; href: string; openerItem: OpenerItem; at: number }[];
  media?: MediaState | null;
  lastWebTab?: { id: number; url: string; title: string };
  locked?: boolean;
}

/** storage.session when it exists (it survives service-worker restarts), else memory. */
class SessionState {
  private mem: Session = { tabNav: {}, tabOpener: {}, pendingOpeners: [] };
  private loaded: Promise<void> | null = null;
  private area = (browser.storage as { session?: typeof browser.storage.local }).session;

  private load(): Promise<void> {
    if (!this.loaded) {
      this.loaded = (async () => {
        if (!this.area) return;
        try {
          const r = (await this.area.get('s')).s as Session | undefined;
          if (r) this.mem = { ...this.mem, ...r };
        } catch {
          this.area = undefined;
        }
      })();
    }
    return this.loaded;
  }

  async get(): Promise<Session> {
    await this.load();
    return this.mem;
  }

  async update(fn: (s: Session) => void): Promise<Session> {
    await this.load();
    fn(this.mem);
    if (this.area) await this.area.set({ s: this.mem }).catch(() => {});
    return this.mem;
  }
}

const isWeb = (url?: string) => !!url && /^https?:\/\//.test(url);

export class Engine {
  readonly db = new Db();
  readonly buffer = new RecordBuffer(this.db);
  readonly session = new SessionState();
  private settingsCache: SettingsCache | undefined;
  private defs: { definitions: SiteDefinition[]; active: ActiveDefinition[] } | undefined;
  private deviceIdP: Promise<string> | undefined;
  private syncing: Promise<SyncOutcome | undefined> | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshing: Promise<void> | null = null;
  /** When the last pairing offer was taken. In memory: the worker outlives the few seconds this is compared over. */
  private lastOfferAt: number | undefined;
  caps: Capabilities = { mode: 'full', missing: [], checkedAt: 0 };

  // ---- identity and caches ------------------------------------------------------

  deviceId(): Promise<string> {
    this.deviceIdP ??= (async () => {
      const r = await browser.storage.local.get(K.deviceId);
      let id = r[K.deviceId] as string | undefined;
      if (!id) {
        id = ulid();
        await browser.storage.local.set({ [K.deviceId]: id });
      }
      return id;
    })();
    return this.deviceIdP;
  }

  async settings(): Promise<DeviceSettings> {
    this.settingsCache ??= await loadSettings(this.db);
    return this.settingsCache?.settings ?? {};
  }

  private async tombstones(): Promise<Tombstone[]> {
    return (await this.settings()).tombstones ?? [];
  }

  async definitions(): Promise<{ definitions: SiteDefinition[]; active: ActiveDefinition[] }> {
    if (!this.defs) {
      this.defs = effectiveDefinitions(BUNDLED_DEFINITIONS, await loadDefsState(this.db), CORE_VERSION);
      await browser.storage.local.set({ [K.activeDefinitions]: this.defs.active });
    }
    return this.defs;
  }

  // ---- capabilities (PRD §14 spike 2 fallback) ------------------------------------

  async detectCapabilities(): Promise<Capabilities> {
    const missing: string[] = [];
    const b = browser as unknown as Record<string, any>;
    const probe = async (name: string, ok: () => unknown) => {
      try {
        if (!(await ok())) missing.push(name);
      } catch {
        missing.push(name);
      }
    };
    await probe('tabs', async () => b.tabs?.query && b.tabs.onActivated && (await b.tabs.query({ active: true })));
    await probe('windows', async () => b.windows?.onFocusChanged && (await b.windows.getAll()));
    await probe('webNavigation', () => b.webNavigation?.onCommitted);
    await probe('alarms', async () => b.alarms?.create && b.alarms.onAlarm && ((await b.alarms.getAll()) ?? true));
    // The user can force the fallback when an API exists but misbehaves (e.g. focus events that never fire).
    const forced = !!(await browser.storage.local.get(K.forceContentOnly))[K.forceContentOnly];
    const wasFull = this.caps.mode === 'full';
    this.caps = { mode: missing.length || forced ? 'content-only' : 'full', missing, forced, checkedAt: Date.now() };
    await browser.storage.local.set({ [K.capabilities]: this.caps });
    // Leaving full mode: drop the window-focus hint so pages fall back to their own focus signals.
    if (wasFull && this.caps.mode !== 'full' && !missing.includes('tabs')) await this.broadcast({ type: 'hints', hints: { windowFocused: undefined } });
    return this.caps;
  }

  /** Posts Quiet Feed asked to save (it shows its own message), and saves already told, each with when. */
  private askedSaves = new Map<string, number>();
  private toldSaves = new Map<string, number>();

  /**
   * A press on the site's own bookmark button, now stored: Quiet Feed shows "Saved to Rot Report" in that tab. Once per
   * save, never for a save Quiet Feed asked for, nothing for an unsave, and nothing for a save taken back in the same
   * batch (pressed on and off before the page sent it). Quiet Feed missing or older: ignored.
   */
  private tellQuietFeed(tabId: number, records: CaptureRecord[], fresh: number): void {
    for (const m of [this.askedSaves, this.toldSaves]) for (const [k, at] of m) if (at < Date.now() - 60_000) m.delete(k);
    // What the batch leaves each post as (the buffer's own merge): a save undone later in it no longer carries saved_at.
    const final = new Map<string, CaptureRecord>();
    for (const r of records) if (r.type === 'item') final.set(mergeKey(r), mergeRecord(final.get(mergeKey(r)), r));
    for (const r of final.values()) {
      if (r.type !== 'item' || (r.platform !== 'x' && r.platform !== 'instagram') || !((r.saved_at ?? 0) > fresh)) continue;
      const post = `${r.platform}:${r.platform_item_id}`;
      const save = `${post}:${r.saved_at}`;
      if (this.askedSaves.has(post) || this.toldSaves.has(save)) continue;
      this.toldSaves.set(save, Date.now());
      void (async () => browser.runtime.sendMessage(QUIET_FEED_ID, { type: 'saved', tabId, item_id: r.platform_item_id }))().catch(() => {});
    }
  }

  // ---- records in ---------------------------------------------------------------

  async ingest(records: CaptureRecord[], sender?: { tab?: Tab }): Promise<ActionResult> {
    if (!(await getConfig())?.token) return { ok: false, error: 'unpaired' };
    // The server rejected the token: nothing can upload, so don't keep recording until the user pairs again.
    if ((await getStatus()).needsRepair) return { ok: false, error: 'needs-repair' };
    const valid = records.filter((r) => r && typeof r === 'object' && (r.type === 'visit' || r.type === 'item' || r.type === 'focus_span'));
    if (!valid.length) return { ok: true, added: 0 };
    const ts = await this.tombstones();
    let lookup: ((id: string) => string | undefined) | undefined;
    if (ts.some((t) => t.target_type === 'domain')) {
      const ids = valid.filter((r) => r.type !== 'visit').map((r) => (r as { visit_id?: string }).visit_id).filter((x): x is string => !!x);
      const map = await visitDomains(this.db, ids);
      for (const r of valid) if (r.type === 'visit') map.set(r.id, r.domain);
      lookup = (id) => map.get(id);
    }
    const res = await this.buffer.add(valid, ts, lookup);
    if (res.evicted) await patchStatus((st) => ({ bufferEvicted: (st.bufferEvicted ?? 0) + res.evicted }));
    const kept = ts.length ? valid.filter((r) => !ts.some((t) => tombstoneCovers(r, t, lookup))) : valid;
    await rollupAdd(this.db, kept).catch(() => {});
    // A bookmark pressed on the site itself (or pressed off) is looked for on the dashboard at once, like Quiet Feed's.
    const fresh = Date.now() - 10_000;
    if (kept.some((r) => r.type === 'item' && Math.max(r.saved_at ?? 0, r.unsaved_at ?? 0) > fresh)) this.syncAfterCurrent();
    else this.scheduleActivitySync();
    if (sender?.tab?.id !== undefined) this.tellQuietFeed(sender.tab.id, kept, fresh);
    return { ok: true, ...res };
  }

  // ---- upload ---------------------------------------------------------------------

  /** After page activity: upload soon, but not more often than every 30 s. Also the only trigger when alarms are missing. */
  scheduleActivitySync(): void {
    if (this.syncTimer) return;
    void getStatus().then((st) => {
      if (this.syncTimer) return;
      const now = Date.now();
      const earliest = Math.max((st.lastAttemptAt ?? 0) + ACTIVITY_SYNC_MIN_GAP_MS, st.nextAttemptAt ?? 0);
      const wait = Math.max(2000, earliest - now);
      // A service worker may be stopped before a long timer fires; the alarm (or the next page
      // message) picks it up then.
      if (wait > 25_000 && this.caps.mode === 'full') return;
      this.syncTimer = setTimeout(() => {
        this.syncTimer = undefined;
        void this.sync();
      }, Math.min(wait, 25_000));
    });
  }

  /** Upload as soon as possible; an upload already running may have read the buffer before the newest record, so run after it. */
  private syncAfterCurrent(): void {
    const run = () => void this.sync();
    if (this.syncing) void this.syncing.finally(run);
    else run();
  }

  sync(force = false): Promise<SyncOutcome | undefined> {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      try {
        const out = await syncOnce(
          { buffer: this.buffer, fetch: (...a) => fetch(...a), getConfig, getStatus, setStatus: patchStatus, now: Date.now },
          { force },
        );
        if (out.kind === 'ok' && out.remaining) setTimeout(() => void this.sync(), 1000);
        if (out.kind === 'unauthorized') await this.pauseRecording();
        return out;
      } catch (e) {
        await patchStatus({ lastError: `sync: ${errStr(e)}`, lastErrorAt: Date.now() });
        return undefined;
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }

  // ---- settings + definitions ----------------------------------------------------------

  /** On start and every 6 h. `force` skips the age check. */
  refresh(force = false): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const config = await getConfig();
        if (!config?.token) return;
        const st = await getStatus();
        if (st.needsRepair) return;
        const now = Date.now();
        if (force || !st.settingsFetchedAt || now - st.settingsFetchedAt >= REFRESH_EVERY_MS) await this.refreshSettingsNow(config);
        if (force || !st.definitionsCheckedAt || now - st.definitionsCheckedAt >= REFRESH_EVERY_MS) await this.refreshDefinitionsNow(config);
        await rollupPrune(this.db).catch(() => {});
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private async refreshSettingsNow(config: Config): Promise<void> {
    const out = await refreshSettings({ db: this.db, fetch: (...a) => fetch(...a), config, now: Date.now });
    if (out.kind === 'unauthorized') return this.markUnauthorized();
    if (out.kind === 'error') return void (await patchStatus({ lastError: out.error, lastErrorAt: Date.now() }));
    await patchStatus({ settingsFetchedAt: Date.now() });
    if (out.kind === 'updated') {
      this.settingsCache = out.cache;
      await this.applyTombstones(out.cache.settings.tombstones ?? []);
      await this.bumpBootRev();
    }
  }

  private async refreshDefinitionsNow(config: Config): Promise<void> {
    const out = await updateDefinitions({
      db: this.db,
      fetch: (...a) => fetch(...a),
      config,
      now: Date.now,
      publicKey: PUBLIC_KEYS,
      bundled: BUNDLED_DEFINITIONS,
      coreVersion: CORE_VERSION,
    });
    if (out.kind === 'unauthorized') return this.markUnauthorized();
    const rejected = Object.entries(out.state.rejected).map(([id, why]) => `${id}: ${why}`);
    await patchStatus({
      definitionsCheckedAt: Date.now(),
      definitionsError: out.kind === 'error' ? out.error : rejected.length ? `rejected ${rejected.join('; ')}` : undefined,
    });
    const before = JSON.stringify(this.defs?.active);
    this.defs = undefined;
    const now = await this.definitions();
    if (JSON.stringify(now.active) !== before) await this.bumpBootRev();
  }

  private async markUnauthorized(): Promise<void> {
    await patchStatus({
      needsRepair: true,
      lastError: 'The server rejected this device’s token (401). Recording is paused until you pair this device again.',
      lastErrorAt: Date.now(),
    });
    await this.pauseRecording();
  }

  /** Token rejected: content scripts stop their collectors (pairing again restarts them through the config change). */
  private async pauseRecording(): Promise<void> {
    await this.session.update((s) => (s.media = null));
    await this.broadcast({ type: 'stop' });
  }

  /** Content scripts watch this key and re-read settings + definitions when it changes. */
  private async bumpBootRev(): Promise<void> {
    await browser.storage.local.set({ bootRev: Date.now() });
  }

  async applyTombstones(ts: readonly Tombstone[]): Promise<number> {
    if (!ts.length) return 0;
    const entries = await this.buffer.all();
    const ids = entries.map((e) => (e.rec.type === 'visit' ? e.rec.id : e.rec.visit_id)).filter((x): x is string => !!x);
    const map = await visitDomains(this.db, ids);
    const removed = await this.buffer.purge(ts, (id) => map.get(id));
    // The local rollup forgets too, so the popup matches what the user deleted.
    const visitHit = new Set<string>();
    await rollupForget(this.db, (row) => {
      for (const t of ts) {
        const target = t.target ?? '';
        // Rollup rows only know their day: a tombstone covers rows up to the day it was made.
        if (t.target_type !== 'visit' && row.day > localDay(t.at)) continue;
        if (t.target_type === 'all') return true;
        if (t.target_type === 'day' && row.day === target) return true;
        if (row.kind === 'visit' && t.target_type === 'visit' && row.key === target) return visitHit.add(row.key), true;
        if (row.kind === 'visit' && t.target_type === 'domain' && row.domain && (row.domain === target || row.domain.endsWith(`.${target}`)))
          return visitHit.add(row.key), true;
        if (row.kind === 'item' && t.target_type === 'account' && row.account?.toLowerCase() === target.toLowerCase()) return true;
      }
      return false;
    }).catch(() => {});
    if (visitHit.size) await rollupForget(this.db, (row) => row.kind === 'item' && visitHit.has(row.key.slice(5).split('|')[0] ?? '')).catch(() => {});
    return removed;
  }

  // ---- content-script bootstrap -----------------------------------------------------------

  async bootstrap(sender?: { tab?: Tab; url?: string }): Promise<Bootstrap | { paired: false }> {
    if (!(await getConfig())?.token) return { paired: false };
    if ((await getStatus()).needsRepair) return { paired: false };
    const [deviceId, settings, defs] = await Promise.all([this.deviceId(), this.settings(), this.definitions()]);
    return { paired: true, deviceId, settings, definitions: defs.definitions, hints: await this.hintsFor(sender?.tab, sender?.url), mode: this.caps.mode };
  }

  private async hintsFor(tab?: Tab, url?: string): Promise<Hints> {
    const hints: Hints = {};
    const s = await this.session.get();
    const now = Date.now();
    if (tab?.windowId !== undefined && s.focusedWindowId !== undefined && this.caps.mode === 'full') {
      hints.windowFocused = !s.locked && tab.windowId === s.focusedWindowId;
    }
    if (tab?.id !== undefined) {
      const nav = s.tabNav[tab.id];
      if (nav && now - nav.at < NAV_TTL_MS) hints.transition = nav.transition;
      const op = s.tabOpener[tab.id];
      if (op && now - op.at < OPENER_TTL_MS) hints.openerItem = op.openerItem;
    }
    if (!hints.openerItem && url) {
      // Content-only mode or a same-tab click: match the clicked link by URL.
      const key = pageKey(url);
      const hit = s.pendingOpeners.find((p) => now - p.at < OPENER_TTL_MS && pageKey(p.href) === key);
      if (hit) hints.openerItem = hit.openerItem;
    }
    if (tab?.id !== undefined && (hints.openerItem || hints.transition)) {
      await this.session.update((x) => {
        delete x.tabOpener[tab.id!];
        x.pendingOpeners = x.pendingOpeners.filter((p) => now - p.at < OPENER_TTL_MS && !(url && pageKey(p.href) === pageKey(url)));
      });
    }
    return hints;
  }

  /** A content script saw a click on a link inside a feed item. The page it opens inherits the item's arrival. */
  async itemOpen(openerItem: OpenerItem, href: string, sender?: { tab?: Tab }): Promise<void> {
    const now = Date.now();
    await this.session.update((s) => {
      s.pendingOpeners = [...s.pendingOpeners.filter((p) => now - p.at < OPENER_TTL_MS), { sourceTabId: sender?.tab?.id, href, openerItem, at: now }].slice(-20);
    });
  }

  // ---- tabs, windows, navigation (full mode only) ------------------------------------------

  async onCommitted(d: { tabId: number; frameId: number; url: string; transitionType: string; transitionQualifiers: string[] }): Promise<void> {
    if (d.frameId !== 0) return;
    const now = Date.now();
    await this.session.update((s) => {
      s.tabNav[d.tabId] = { transition: mapTransition(d.transitionType, d.transitionQualifiers), url: d.url, at: now };
      // Same-tab click on an item link: the pending opener from this tab belongs to this navigation.
      if (d.transitionType === 'link' && !s.tabOpener[d.tabId]) {
        const i = s.pendingOpeners.findIndex((p) => p.sourceTabId === d.tabId && now - p.at < 10_000);
        if (i >= 0) {
          s.tabOpener[d.tabId] = { openerItem: s.pendingOpeners[i]!.openerItem, at: now };
          s.pendingOpeners.splice(i, 1);
        }
      }
      for (const [k, v] of Object.entries(s.tabNav)) if (now - v.at > NAV_TTL_MS) delete s.tabNav[k];
    });
  }

  /** New tab opened from a page (middle-click, target=_blank): attach the source tab's pending opener. */
  async onCreatedNavigationTarget(d: { sourceTabId: number; tabId: number }): Promise<void> {
    const now = Date.now();
    await this.session.update((s) => {
      const i = s.pendingOpeners.findIndex((p) => p.sourceTabId === d.sourceTabId && now - p.at < 10_000);
      if (i >= 0) {
        s.tabOpener[d.tabId] = { openerItem: s.pendingOpeners[i]!.openerItem, at: now };
        s.pendingOpeners.splice(i, 1);
      }
    });
  }

  async onFocusChanged(windowId: number): Promise<void> {
    await this.session.update((s) => (s.focusedWindowId = windowId));
    await this.pushFocusHints();
    await this.evaluateMedia();
  }

  async onIdleState(state: string): Promise<void> {
    await this.session.update((s) => (s.locked = state === 'locked'));
    await this.pushFocusHints();
    await this.evaluateMedia(); // locking ends a background-audio span; unlocking may start one
  }

  async onTabActivated(info: { tabId: number; windowId: number }): Promise<void> {
    const s = await this.session.get();
    if (this.caps.mode === 'full' && s.focusedWindowId !== undefined) {
      this.sendToTab(info.tabId, { type: 'hints', hints: { windowFocused: !s.locked && info.windowId === s.focusedWindowId } });
    }
    await this.rememberWebTab(info.tabId);
    await this.evaluateMedia();
  }

  async onTabRemoved(tabId: number): Promise<void> {
    await this.session.update((s) => {
      delete s.tabNav[tabId];
      delete s.tabOpener[tabId];
    });
    await this.evaluateMedia();
  }

  private async rememberWebTab(tabId: number): Promise<void> {
    try {
      const tab = (await browser.tabs.get(tabId)) as Tab;
      if (isWeb(tab.url)) await this.session.update((s) => (s.lastWebTab = { id: tabId, url: tab.url!, title: tab.title ?? '' }));
    } catch {
      /* tab gone */
    }
  }

  private async pushFocusHints(): Promise<void> {
    if (this.caps.mode !== 'full') return;
    const s = await this.session.get();
    let tabs: Tab[] = [];
    try {
      tabs = (await browser.tabs.query({ active: true })) as Tab[];
    } catch {
      return;
    }
    for (const t of tabs) {
      if (t.id === undefined || !isWeb(t.url)) continue;
      this.sendToTab(t.id, { type: 'hints', hints: { windowFocused: !s.locked && t.windowId === s.focusedWindowId } });
    }
  }

  sendToTab(tabId: number, msg: ToContent): void {
    try {
      void browser.tabs.sendMessage(tabId, msg).catch(() => {});
    } catch {
      /* tabs API missing */
    }
  }

  async broadcast(msg: ToContent): Promise<void> {
    try {
      const tabs = (await browser.tabs.query({})) as Tab[];
      for (const t of tabs) if (t.id !== undefined && isWeb(t.url)) this.sendToTab(t.id, msg);
    } catch {
      /* content-only mode: content scripts watch storage instead */
    }
  }

  // ---- audible background tabs → focus_span(kind=media) ----------------------------------------

  async evaluateMedia(): Promise<void> {
    if (this.caps.missing.includes('tabs') || this.caps.forced) return;
    const config = await getConfig();
    const s = await this.session.get();
    let qualifying = false;
    if (config?.token) {
      try {
        const tabs = (await browser.tabs.query({ audible: true })) as Tab[];
        const ex = (await this.settings()).exclusions;
        qualifying = !s.locked && tabs.some(
          (t) =>
            isWeb(t.url) &&
            !exclusionReason(t.url!, { extraExcludedHosts: ex?.extra_hosts, allowedHosts: ex?.allowed_hosts }) &&
            // Background: not the visible tab of the focused window. Nothing counts while the screen is locked.
            !(t.active && t.windowId === s.focusedWindowId),
        );
      } catch {
        return;
      }
    }
    const step = stepMedia(s.media, qualifying, Date.now());
    if (JSON.stringify(step.media) !== JSON.stringify(s.media ?? null)) await this.session.update((x) => (x.media = step.media));
    for (const [a, b] of step.spans) await this.ingest([await this.mediaSpan(a, b)]);
  }

  private async mediaSpan(startedAt: number, endedAt: number): Promise<FocusSpanRecord> {
    return {
      type: 'focus_span',
      id: ulid(startedAt),
      schema_version: SCHEMA_VERSION,
      collector_version: CORE_VERSION,
      device_id: await this.deviceId(),
      tz: deviceTimeZone(startedAt),
      utc_offset_min: -new Date(startedAt).getTimezoneOffset(),
      started_at: startedAt,
      ended_at: endedAt,
      kind: 'media',
    };
  }

  // ---- pages: pairing, tags, status ------------------------------------------------------------

  /**
   * A bookmark from Quiet Feed (lib/bookmarks.ts). Answers ok only after the collector in that tab has recorded the
   * save on the item and handed the record to this worker; anything else means "not kept" and Quiet Feed falls back
   * to the site's own bookmark.
   */
  async externalSave(raw: unknown): Promise<SaveReply> {
    const save = parseExternalSave(raw);
    if (!save) return { ok: false, reason: 'bad_message' };
    if (!(await getConfig())?.token) return { ok: false, reason: 'unpaired' };
    if ((await getStatus()).needsRepair) return { ok: false, reason: 'repair_needed' };
    this.askedSaves.set(`${save.platform}:${save.item_id}`, Date.now());
    return this.toCollector(save.tabId, { type: 'recordSave', item_id: save.item_id, url: save.url, at: save.at });
  }

  /**
   * Quiet Feed's Undo of a save it just made (lib/bookmarks.ts). Answered like a save: ok only once the collector in
   * that tab has withdrawn the save and handed the record to this worker. Not ok: the save stands.
   */
  async externalUnsave(raw: unknown): Promise<SaveReply> {
    const unsave = parseExternalUnsave(raw);
    if (!unsave) return { ok: false, reason: 'bad_message' };
    if (!(await getConfig())?.token) return { ok: false, reason: 'unpaired' };
    if ((await getStatus()).needsRepair) return { ok: false, reason: 'repair_needed' };
    const reply = await this.toCollector(unsave.tabId, { type: 'recordUnsave', item_id: unsave.item_id, at: unsave.at });
    // Taken back: the post is no longer one Quiet Feed saved, so a press on the site's own button gets its message again.
    // (After the collector answered, so its records up to the Undo are already in and can't be told as a new save.)
    if (reply.ok) this.askedSaves.delete(`${unsave.platform}:${unsave.item_id}`);
    return reply;
  }

  /** A message from Quiet Feed: a save, or the Undo of one. */
  externalMessage(raw: unknown): Promise<SaveReply> {
    return (raw as { type?: unknown } | null)?.type === 'unsave' ? this.externalUnsave(raw) : this.externalSave(raw);
  }

  private async toCollector(tabId: number, msg: ToContent): Promise<SaveReply> {
    try {
      const reply = (await Promise.race([
        browser.tabs.sendMessage(tabId, msg, { frameId: 0 }),
        new Promise((r) => setTimeout(() => r({ ok: false, reason: 'timeout' }), 2500)),
      ])) as Partial<SaveReply> | undefined;
      if (reply?.ok !== true) return { ok: false, reason: (reply as { reason?: string } | undefined)?.reason ?? 'no_collector' };
      // A save (or its Undo) is something the user did on purpose and looks for on the dashboard: upload it now, not
      // with the next batch.
      this.syncAfterCurrent();
      return { ok: true };
    } catch {
      return { ok: false, reason: 'no_collector' };
    }
  }

  /**
   * A dashboard's "Pair this browser" button (via the content script). Nothing is paired here: the offer is stored and
   * the options page opens with it filled in, for the user to confirm. The server address is the origin of the page
   * the browser says sent it, never something the page supplies, so a site can only offer its own address. A second
   * offer within a few seconds is ignored, and an offer that would move this browser to another server says so.
   */
  async offerPairing(sender: { url?: string; frameId?: number } | undefined, code: string, deviceName?: string): Promise<ActionResult> {
    if (!sender?.url || (sender.frameId !== undefined && sender.frameId !== 0)) return { ok: false, error: 'not a page' };
    let serverUrl: string;
    try {
      serverUrl = normalizeServerUrl(new URL(sender.url).origin);
    } catch (e) {
      return { ok: false, error: errStr(e) };
    }
    if (typeof code !== 'string' || !/^[0-9A-Za-z-]{6,24}$/.test(code.trim())) return { ok: false, error: 'bad code' };
    const at = Date.now();
    if (tooSoon(this.lastOfferAt, at)) return { ok: false, error: 'too soon after another offer' };
    this.lastOfferAt = at;
    const offer: PairOffer = { serverUrl, code: code.trim(), deviceName: typeof deviceName === 'string' ? deviceName.slice(0, 80) : undefined, at };
    const replaces = replacedServer(serverUrl, await getConfig());
    if (replaces) offer.replaces = replaces;
    await browser.storage.local.set({ [K.pairOffer]: offer });
    await browser.runtime.openOptionsPage();
    return { ok: true };
  }

  async pair(serverUrl: string, code: string, deviceName?: string): Promise<ActionResult> {
    let base: string;
    try {
      base = normalizeServerUrl(serverUrl);
    } catch (e) {
      return { ok: false, error: errStr(e) };
    }
    const clean = code.trim().toUpperCase();
    const current = await getConfig();
    let res: Response;
    try {
      const body: Record<string, string> = { code: clean };
      if (deviceName?.trim()) body.device_name = deviceName.trim();
      // Pairing again with the same server: send the current token so the server replaces it. Never to another server.
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (current?.token && current.serverUrl === base) headers.authorization = `Bearer ${current.token}`;
      res = await fetch(apiUrl({ serverUrl: base }, '/pair'), { method: 'POST', headers, body: JSON.stringify(body) });
    } catch (e) {
      return { ok: false, error: `Couldn’t reach ${base}. Check the address and your connection (${errStr(e)}).` };
    }
    const contentType = res.headers.get('content-type');
    if (!res.ok) {
      let code: string | undefined;
      let description: string | undefined;
      try {
        const j = (await res.json()) as { error?: string; description?: string };
        code = j.error;
        description = j.description;
      } catch {
        /* not JSON */
      }
      return { ok: false, error: pairFailureMessage(res.status, contentType, code, description) };
    }
    let j: { token?: string; token_id?: string; device_name?: string };
    try {
      j = (await res.json()) as typeof j;
    } catch {
      // 200 with an HTML page: a login screen or some other site answered, not Rot Report.
      return { ok: false, error: NOT_A_SERVER };
    }
    if (!j?.token) return { ok: false, error: NOT_A_SERVER };
    const config: Config = { serverUrl: base, token: j.token, tokenId: j.token_id, deviceName: j.device_name ?? deviceName, pairedAt: Date.now() };
    // Another server than before: what was recorded for the old one is not uploaded to the new one, and the old one's
    // settings (exclusions, text policy, what was forgotten) are not applied in its name. Open pages go back to the
    // defaults until the new server's settings arrive.
    const moved = !!current && current.serverUrl !== base;
    if (moved) {
      await this.buffer.clear();
      await this.db.kvDelete(SETTINGS_KEY);
    }
    await browser.storage.local.set({ [K.config]: config, [K.status]: { ...EMPTY_STATUS } });
    this.settingsCache = undefined;
    if (moved) await this.bumpBootRev();
    await this.refresh(true);
    return { ok: true, deviceName: config.deviceName };
  }

  /** Forget the token, the buffer, the caches and the local rollup. The device id stays. */
  async disconnect(): Promise<ActionResult> {
    await browser.storage.local.remove([K.config, K.status, K.tags]);
    await this.db.clearAll();
    this.settingsCache = undefined;
    this.defs = undefined;
    await this.session.update((s) => (s.media = null));
    await this.broadcast({ type: 'stop' });
    return { ok: true };
  }

  async tag(target_type: 'domain' | 'account', target: string, valued: boolean | null): Promise<ActionResult> {
    const config = await getConfig();
    if (!config?.token) return { ok: false, error: 'Not paired' };
    try {
      const res = await fetch(apiUrl(config, '/tags'), {
        method: 'POST',
        headers: authHeaders(config, { 'content-type': 'application/json' }),
        body: JSON.stringify({ target_type, target, valued }),
      });
      if (res.status === 401) {
        await this.markUnauthorized();
        return { ok: false, error: 'The server rejected this device’s token. Pair again.' };
      }
      if (!res.ok) return { ok: false, error: (await errorFrom(res)).message };
    } catch (e) {
      return { ok: false, error: plainNetworkError(e) };
    }
    const tags = await getTags();
    const k = `${target_type}:${target}`;
    if (valued === null) delete tags[k];
    else tags[k] = { target_type, target, valued, at: Date.now() };
    await browser.storage.local.set({ [K.tags]: tags });
    return { ok: true };
  }

  /** The page the popup's tag buttons act on: the active web tab, or the last one seen. */
  async currentTab(): Promise<{ url: string; title: string } | null> {
    try {
      const [t] = (await browser.tabs.query({ active: true, lastFocusedWindow: true })) as Tab[];
      if (t && isWeb(t.url)) return { url: t.url!, title: t.title ?? '' };
    } catch {
      /* no tabs API */
    }
    const s = await this.session.get();
    return s.lastWebTab ? { url: s.lastWebTab.url, title: s.lastWebTab.title } : null;
  }

  /** Content-only mode has no tabs API: content scripts report themselves as the last web page. */
  async noteWebPage(url: string, title: string, tabId?: number): Promise<void> {
    if (!isWeb(url)) return;
    await this.session.update((s) => (s.lastWebTab = { id: tabId ?? -1, url, title }));
  }
}
