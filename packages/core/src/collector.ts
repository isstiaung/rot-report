/**
 * The page-side collector (spec/collector-api.md). Touches only the page: no storage, no network, no extension
 * APIs. Emits capture records to the host's sink.
 */
import type { HooksMap, SurfaceMatch } from './adapter/hooks';
import { Adapter, adapterFor, hostMatches, type PageEnv } from './adapter/runtime';
import { SERVED_KINDS, type DefAction, type LayoutId, type SiteDefinition } from './adapter/types';
import { validateDefinition } from './adapter/validate';
import { privacyFloorViolation } from './definitions-verify';
import { EngagedClock } from './engaged-clock';
import { ItemTracker, type TrackedItem } from './item-tracker';
import { analyzePage, mainContent, scrollPct } from './page';
import { readState } from './read-state';
import { resolveSettings, textPolicyFor, type DeviceSettings, type ResolvedSettings } from './settings';
import { applyItemPolicy, applyPagePolicy, type TextPolicy } from './text';
import {
  SCHEMA_VERSION,
  type Arrival,
  type CaptureRecord,
  type FeedMode,
  type FocusSpanRecord,
  type ItemAction,
  type ItemRecord,
  type PageType,
  type RecordBase,
  type Sink,
  type Source,
  type VisitRecord,
} from './types';
import { deviceTimeZone } from './tz';
import { ulid } from './ulid';
import { bareHost, domainOf, exclusionReason, genericKeepParams, normalizeUrl, type ExclusionReason } from './url';
import { COLLECTOR_VERSION, semverLte } from './version';

export type Transition = 'typed' | 'link' | 'bookmark' | 'generated' | 'reload' | 'auto' | 'other';

export interface CollectorHints {
  /** Host's knowledge of OS/browser window focus. */
  windowFocused?: boolean;
  /** webNavigation transition for this page load. */
  transition?: Transition;
  /** The feed item this page was opened from (its arrival is inherited). */
  openerItem?: { platform: string; platform_item_id: string; arrival: Arrival };
}

export interface CollectorOptions {
  source: Source;
  deviceId: string;
  sink: Sink;
  /** spec/api.md DeviceSettings; may be partial, core fills defaults. */
  settings?: Partial<DeviceSettings>;
  /**
   * Site definitions; each is validated again. One this core can't use (invalid here, or its `min_core` is newer than
   * this core) is dropped and reported in `debug().rejected_definitions`, and nothing is recorded on its hosts: without
   * the definition the core doesn't know which of the site's pages are private.
   */
  definitions?: readonly unknown[];
  hints?: CollectorHints;
  now?: () => number;
  /** Build-time site hooks keyed by site id (sites/<id>/hooks.ts). */
  hooks?: HooksMap;
  /** The window to observe. Default: the global window. */
  window?: Window;
}

/** `definition`: a definition exists for this host but this core can't use it (core 0.1.11). */
export type ExcludedReason = ExclusionReason | 'private' | 'definition';

export interface CollectorDebug {
  visit: VisitRecord | null;
  items: ItemRecord[];
  excluded: boolean;
  reason: ExcludedReason | null;
  surface: string | null;
  layout: LayoutId | null;
  adapter: string | null;
  page_type: PageType | null;
  rejected_definitions: Array<{ id: string; errors: string[] }>;
}

export interface Collector {
  start(): void;
  setHints(hints: Partial<CollectorHints>): void;
  updateSettings(settings: Partial<DeviceSettings>): void;
  updateDefinitions(definitions: readonly unknown[]): void;
  flush(reason?: string): void;
  stop(): void;
  debug(): CollectorDebug;
  /** The tracked feed item containing `el` (e.g. a clicked link), for opener-item inheritance. */
  itemFor(el: Element): { platform: string; platform_item_id: string; arrival: Arrival } | null;
  /**
   * A bookmark (Quiet Feed's Save): marks the item saved, with its time and permalink, and emits it at once.
   * Synchronous. True once recorded and emitted to the sink; false if nothing is being recorded here (not running,
   * excluded or private page, no site adapter) or `item_id` isn't an item seen on this page.
   */
  recordSave(save: { item_id: string; url: string; at: number }): boolean;
  /**
   * Takes back this visit's save of an item (Quiet Feed's Undo): clears its save time and link, puts its action back to
   * what it was before the save, sets `unsaved_at`, and emits it at once. Synchronous. True once withdrawn and emitted;
   * false if nothing is being recorded here, `item_id` isn't an item seen on this page, or the item isn't saved.
   * Removing a `data-ind-action="save"` marker never withdraws a save; only this call does.
   */
  recordUnsave(unsave: { item_id: string; at: number }): boolean;
}

/** Heartbeat interval while engaged (collector-api.md). */
export const HEARTBEAT_MS = 15_000;
/** Route poll fallback (also drives heartbeat timing). */
export const TICK_MS = 1_000;
/** A click within this long before a route change counts as the cause of the navigation. */
const CLICK_NAV_MS = 2_000;
/** Mutation batches are processed this long after the last one. */
const MUTATION_DEBOUNCE_MS = 150;
/** Ticks come every second. A silence this long means the timer did not run: the machine slept, or the tab was frozen. */
const AWAY_GAP_MS = 5_000;
/** After an in-page navigation the document is not read for this long: it still shows the page before. */
const ROUTE_SETTLE_MS = 1_000;
/** Minimum time between two analyses of the same page (it walks the page's main text). */
const REANALYZE_MS = 60_000;
/** IntersectionObserver thresholds: fine near 0 so the "50% of viewport" rule works for very tall items. */
export const IO_THRESHOLDS = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1];

const MARKER_ATTRS = ['data-ind-hidden', 'data-ind-action', 'data-ind-redirected-from', 'data-ind-feed-mode', 'data-ind-kind', 'aria-selected', 'aria-expanded', 'aria-modal'];
const ACTIONS: readonly ItemAction[] = ['open', 'like', 'save', 'skip', 'reply'];

type ArrivalSource = 'marker' | 'surface' | 'opener' | 'nav' | 'inherit' | 'none';

interface ItemState {
  recordId: string;
  kind: string;
  author?: string;
  text?: string;
  media_type?: string;
  action: ItemAction;
  /** Value of the item's data-ind-action when last read (a change = a new action). */
  markerAction?: string;
  /** Clicked (acted on) before the tracker called it seen. */
  forcedSeenAt?: number;
  savedAt?: number;
  savedUrl?: string;
  /** The action before it became 'save' (recordSave or a "save" marker); restored by recordUnsave. */
  preSaveAction?: ItemAction;
  /** When the last save was withdrawn (recordUnsave); cleared by a new save. */
  unsavedAt?: number;
  blockedAt?: number;
  blockedKind?: string;
  lastSent?: string;
}

interface Visit {
  id: string;
  key: string;
  url: string;
  domain: string;
  startedAt: number;
  adapter: Adapter | null;
  surface: SurfaceMatch | null;
  layout: LayoutId | null;
  pageType: PageType;
  arrival: Arrival;
  arrivalSource: ArrivalSource;
  cause: 'load' | 'route' | 'resume';
  clock: EngagedClock;
  tracker: ItemTracker;
  items: Map<string, ItemState>;
  /** Items whose record may have changed for a reason the tracker doesn't see (text, kind, an action). */
  dirtyItems: Set<string>;
  /** What every item's record depends on (surface, arrival, settings) when the items were last sent. */
  itemsBasis?: string;
  itemsSettings?: ResolvedSettings;
  elId: Map<Element, string>;
  title: string;
  excerpt: string;
  wordCount: number;
  publishedAt?: string;
  maxScroll: number;
  blockerActive: boolean;
  feedMode: FeedMode;
  emitted: boolean;
  /** The page was visible at some point. A tab loaded in the background and never looked at emits nothing. */
  seen: boolean;
  /**
   * Opened by an in-page navigation and not read yet: at that instant the document still showed the page before, so
   * its title and text are not this visit's.
   */
  unsettled: boolean;
  /** The title a page that is not recorded left on the document. It is never taken as this visit's. */
  staleTitle?: string;
  /** On a site with a definition: when the title last changed, and what it was before. */
  titleAt?: number;
  titleBefore?: string;
  /** When the page was last analysed (non-adapter pages), and the main element found then. */
  analyzedAt?: number;
  main?: Element | null;
  lastHeartbeatAt?: number;
  lastActiveAt: number;
  lastEngagedMs: number;
  lastScrollSent: number;
  ended?: number;
}

function stripUndefined<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined) delete o[k];
  return o;
}



export function createCollector(opts: CollectorOptions): Collector {
  const win: Window = opts.window ?? (globalThis as unknown as Window);
  const doc = win.document;
  const now = opts.now ?? (() => Date.now());
  let settings: ResolvedSettings = resolveSettings(opts.settings);
  let hints: CollectorHints = { ...opts.hints };
  const hooks: HooksMap = opts.hooks ?? {};
  let adapters: Adapter[] = [];
  let rejected: Array<{ id: string; errors: string[] }> = [];
  /** Hosts of the definitions this core can't use: nothing is recorded there. */
  let unusableHosts: string[] = [];
  /**
   * The definitions the collector started with, by site id (0.1.12). A later update may add private pages to a site,
   * never drop one, drop one of its hosts or drop the site, and no definition under another id may take over its
   * hosts: whatever can reach `updateDefinitions` can't open up a page that was private.
   */
  let floor: Map<string, SiteDefinition> | null = null;

  let started = false;
  let visit: Visit | null = null;
  let excludedReason: ExcludedReason | null = null;
  let currentKey = '';
  let docFocused = typeof doc.hasFocus === 'function' ? doc.hasFocus() : true;
  let lastHref = '';
  let lastBeatAt = 0;
  let lastClick: { at: number; itemId?: string; arrival?: Arrival; action: DefAction | null; link: boolean } | null = null;
  let firstLoad = true;
  let io: IntersectionObserver | null = null;
  let mo: MutationObserver | null = null;
  /** Waits for <html> when start() runs at document start (WebView injection, addInitScript). */
  let waitForRoot: MutationObserver | null = null;
  let waitForRootTimer: ReturnType<typeof setInterval> | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;
  let mutationTimer: ReturnType<typeof setTimeout> | null = null;
  /** A window `blur` waiting to be judged (see the listener). */
  let blurTimer: ReturnType<typeof setTimeout> | null = null;
  /** The DOM changed since the last page analysis. */
  let pageDirty = true;
  /** The title of the last recorded visit on this document: known not to belong to a private page. */
  let lastRecordedTitle: string | undefined;
  let lastScrollMeasure = 0;
  let lastPointerMove = 0;
  /** When the collector last ran (a tick, or an event that settled the items). */
  let lastAliveAt = now();
  /** The items are paused because nobody was there (idle, or the timer stopped). The next input or tick may start them again. */
  let away = false;
  /** The last tick at which a video on the page was playing. */
  let lastMediaAt = -Infinity;
  const cleanups: Array<() => void> = [];

  setDefinitions(opts.definitions ?? []);

  // ── helpers ──

  function setDefinitions(defs: readonly unknown[]): void {
    adapters = [];
    rejected = [];
    unusableHosts = [];
    for (const d of defs) {
      const r = validateDefinition(d);
      const broken = r.ok && floor ? privacyFloorViolation(r.def, floor.values()) : null;
      const errors = !r.ok
        ? r.errors
        : !semverLte(r.def.min_core, COLLECTOR_VERSION)
          ? [`needs core ${r.def.min_core}`]
          : broken
            ? [{ surface: 'drops a private page of the definition it replaces', host: 'drops a host of the definition it replaces', overlap: `covers a host of the definition ${broken.id}` }[broken.kind]]
            : null;
      if (r.ok && !errors) {
        adapters.push(new Adapter(r.def, hooks[r.def.id] ?? {}));
        continue;
      }
      rejected.push({ id: String((d as { id?: unknown })?.id ?? '?'), errors: errors ?? [] });
      // The site is not measured as a plain web page instead: that would record the pages its definition keeps private.
      const hosts = (d as { hosts?: unknown } | null)?.hosts;
      if (Array.isArray(hosts)) for (const h of hosts) if (typeof h === 'string' && h) unusableHosts.push(h.toLowerCase());
    }
    if (!floor) {
      floor = new Map();
      for (const a of adapters) floor.set(a.def.id, a.def);
    } else {
      // A site the collector started with and the update leaves out is not measured as a plain web page either.
      for (const [id, def] of floor) if (!adapters.some((a) => a.def.id === id)) unusableHosts.push(...def.hosts.map((h) => h.toLowerCase()));
    }
  }

  function base(): RecordBase {
    return {
      schema_version: SCHEMA_VERSION,
      collector_version: COLLECTOR_VERSION,
      device_id: opts.deviceId,
      tz: deviceTimeZone(now()),
      utc_offset_min: -new Date(now()).getTimezoneOffset(),
    };
  }

  function emit(r: CaptureRecord): void {
    try {
      opts.sink(r);
    } catch {
      /* the host's problem; never break the page */
    }
  }

  function env(): PageEnv {
    return { doc, path: win.location.pathname, width: win.innerWidth || doc.documentElement.clientWidth || 0 };
  }

  const visible = (): boolean => doc.visibilityState !== 'hidden';
  const focused = (): boolean => docFocused && hints.windowFocused !== false;

  function overlayOpen(v: Visit): boolean {
    return !!v.adapter?.overlayOpen(doc);
  }

  /** A video on the page is playing: someone watching one touches nothing, sometimes for minutes. */
  function mediaPlaying(): boolean {
    for (const m of doc.querySelectorAll('video')) if (!m.paused && !m.ended && m.readyState > 2) return true;
    return false;
  }

  /**
   * When the items go quiet: at the idle cut-off, or later while a video on the page plays (two ticks after it was
   * last seen playing). Engaged time keeps to the cut-off alone, so a post's dwell can be longer than the engaged
   * time around it when its video was watched hands-off, as it could before dwell paused for idleness at all.
   */
  function quietAt(v: Visit): number {
    return Math.max(v.clock.idleAt(), lastMediaAt + 2 * TICK_MS);
  }

  /**
   * Items stop gathering dwell when nobody is there: at the idle cut-off unless a video is playing, and at the last
   * tick before the timer stopped running for a while. Called before anything moves or reads the tracker, so the pause
   * is dated when it began, not when it was noticed. `endAt` is for a visit that is closing: nothing counts after its end.
   */
  function settleAway(v: Visit, t: number, endAt = Infinity): void {
    const idleAt = quietAt(v);
    const from = Math.min(t > idleAt ? idleAt : Infinity, t - lastAliveAt > AWAY_GAP_MS ? lastAliveAt : Infinity, endAt);
    lastAliveAt = t;
    if (from === Infinity) return;
    v.tracker.setPaused(true, Math.max(from, v.startedAt));
    away = true;
  }

  function updatePause(t: number): void {
    const v = visit;
    if (!v) return;
    settleAway(v, t);
    away = t > quietAt(v);
    v.tracker.setPaused(away || !visible() || !focused() || overlayOpen(v), t);
  }

  function markers(): { redirected: boolean; paged: boolean; hidden: boolean } {
    const html = doc.documentElement;
    return {
      redirected: html.hasAttribute('data-ind-redirected-from'),
      paged: html.getAttribute('data-ind-feed-mode') === 'paged',
      hidden: !!doc.querySelector('[data-ind-hidden]'),
    };
  }

  function readMarkers(v: Visit): void {
    const m = markers();
    if (m.hidden || m.redirected || m.paged) v.blockerActive = true;
    if (m.paged) v.feedMode = 'paged';
    if (m.redirected && v.arrival !== 'redirect_blocked') {
      v.arrival = 'redirect_blocked';
      v.arrivalSource = 'marker';
    }
  }

  // ── page identity ──

  interface PageState {
    key: string;
    excluded: ExcludedReason | null;
    adapter: Adapter | null;
    surface: SurfaceMatch | null;
    url: string;
  }

  function pageState(): PageState {
    const href = win.location.href;
    const ex = exclusionReason(href, settings.exclusions);
    if (ex) return { key: `excluded:${ex}:${href}`, excluded: ex, adapter: null, surface: null, url: '' };
    let host = '';
    try {
      host = bareHost(new URL(href).hostname);
    } catch {
      /* exclusionReason already caught invalid URLs */
    }
    const adapter = adapterFor(adapters, host);
    if (!adapter && unusableHosts.length && hostMatches(host, unusableHosts)) {
      return { key: `excluded:definition:${href}`, excluded: 'definition', adapter: null, surface: null, url: '' };
    }
    const e = env();
    if (adapter?.isPrivate(e)) return { key: `private:${adapter.id}:${e.path}`, excluded: 'private', adapter, surface: null, url: '' };
    const url = normalizeUrl(href, adapter ? adapter.keepParams(e.path) : genericKeepParams(host, e.path));
    const surface = adapter?.surface(e) ?? null;
    // A sticky surface (IG Reels, Stories) keys the visit by surface, not URL: swiping to the next reel continues it.
    const where = surface?.sticky ? 'sticky' : url;
    return { key: `${where}|${adapter ? `${adapter.id}@${adapter.def.version}` : ''}|${surface?.id ?? ''}`, excluded: null, adapter, surface, url };
  }

  function arrivalFor(ps: PageState, cause: Visit['cause'], t: number, prev: Visit | null): { arrival: Arrival; source: ArrivalSource } {
    if (markers().redirected) return { arrival: 'redirect_blocked', source: 'marker' };
    if (ps.surface) return { arrival: ps.surface.arrival, source: 'surface' };
    if (cause === 'resume' && prev) return { arrival: prev.arrival, source: 'inherit' };
    if (cause === 'load') {
      const o = hints.openerItem;
      if (o && o.arrival && o.arrival !== 'unknown') return { arrival: o.arrival, source: 'opener' };
      const tr = hints.transition;
      if (tr === 'typed' || tr === 'bookmark' || tr === 'generated' || tr === 'link') return { arrival: 'chosen', source: 'nav' };
      return { arrival: 'unknown', source: 'none' };
    }
    if (lastClick && lastClick.link && t - lastClick.at <= CLICK_NAV_MS) {
      if (lastClick.arrival && lastClick.arrival !== 'unknown') return { arrival: lastClick.arrival, source: 'opener' };
      return { arrival: 'chosen', source: 'nav' };
    }
    return { arrival: 'unknown', source: 'none' };
  }

  // ── visit lifecycle ──

  /**
   * Whether the document can be read as this visit's page. After an in-page navigation it is given about a second to
   * change, and it is never read while its title is still the one a page that is not recorded left behind.
   */
  function pageSettled(v: Visit): boolean {
    if (!v.unsettled) return true;
    if (now() - v.startedAt < ROUTE_SETTLE_MS) return false;
    if (v.staleTitle !== undefined && doc.title === v.staleTitle) return false;
    v.unsettled = false;
    return true;
  }

  function refreshPageInfo(v: Visit): void {
    if (v.adapter) {
      // Layout and page type come from the address and the viewport, which are already this page's.
      const e = env();
      v.layout = v.adapter.layout(e.width);
      const pt = v.adapter.pageType(e);
      setPageType(v, pt);
      if (pageSettled(v) && doc.title !== v.title) {
        v.titleBefore = v.title;
        v.titleAt = now();
        v.title = doc.title;
      }
      return;
    }
    if (!pageSettled(v)) return;
    // Page analysis walks the main content, so it runs only when it can matter: once when the visit is first seen,
    // then at most once a minute while the tab is visible and the page has changed.
    const t = now();
    if (v.analyzedAt !== undefined && (!pageDirty || !visible() || t - v.analyzedAt < REANALYZE_MS)) return;
    if (v.analyzedAt === undefined && !visible()) return;
    let url: URL;
    try {
      url = new URL(win.location.href);
    } catch {
      return;
    }
    pageDirty = false;
    v.analyzedAt = t;
    v.main = mainContent(doc);
    const info = analyzePage(doc, url, settings.caps.excerpt);
    v.title = info.title;
    v.excerpt = info.excerpt;
    v.wordCount = info.wordCount;
    v.publishedAt = info.publishedAt;
    setPageType(v, info.pageType);
  }

  function setPageType(v: Visit, pt: PageType): void {
    if (pt === v.pageType) return;
    v.pageType = pt;
    v.clock.setIdleCutoff(pt === 'article' ? settings.thresholds.idle_article_ms : settings.thresholds.idle_ms, now());
  }

  function measureScroll(v: Visit): void {
    const target = !v.adapter && v.pageType === 'article' ? (v.main?.isConnected ? v.main : null) : null;
    v.maxScroll = Math.max(v.maxScroll, scrollPct(win, doc, target));
  }

  /** `navigated`: opened by an in-page navigation, so the document still shows the page before. */
  function openVisit(ps: PageState, cause: Visit['cause'], t: number, prev: Visit | null = null, navigated = false): void {
    const a = arrivalFor(ps, cause, t, prev);
    const v: Visit = {
      id: ulid(t),
      key: ps.key,
      url: ps.url,
      domain: domainOf(ps.url),
      startedAt: t,
      adapter: ps.adapter,
      surface: ps.surface,
      layout: ps.adapter ? ps.adapter.layout(env().width) : null,
      pageType: 'other',
      arrival: a.arrival,
      arrivalSource: a.source,
      cause,
      clock: new EngagedClock(t, { idleCutoffMs: settings.thresholds.idle_ms }),
      tracker: new ItemTracker(settings.item),
      items: new Map(),
      dirtyItems: new Set(),
      elId: new Map(),
      title: '',
      excerpt: '',
      wordCount: 0,
      maxScroll: 0,
      blockerActive: false,
      feedMode: 'normal',
      emitted: false,
      seen: visible(),
      unsettled: navigated,
      lastActiveAt: t,
      lastEngagedMs: 0,
      lastScrollSent: 0,
    };
    visit = v;
    v.clock.setVisible(visible(), t);
    v.clock.setFocused(focused(), t);
    // Opening a page or route is itself user activity.
    if (visible() && focused()) v.clock.input(t);
    refreshPageInfo(v);
    readMarkers(v);
    measureScroll(v);
    updatePause(t);
    scanItems(t);
    lastBeatAt = t;
  }

  /** Close the visit: final heartbeat with ended_at, unless it was a sub-second bounce nobody saw. */
  function endVisit(t: number, endAt = t): void {
    const v = visit;
    if (!v) return;
    for (const el of v.elId.keys()) io?.unobserve(el);
    // Never read since an in-page navigation opened it (nothing on the page changed and no tick came after it
    // settled): read it now, but only if the document is still on this visit's page.
    if (v.unsettled && pageState().key === v.key) refreshPageInfo(v);
    if (v.title) lastRecordedTitle = v.title;
    // Settle the items where the visit ends: after a long silence that is well before `t`, the moment someone came
    // back. Then settle the clock at `t` (it stops at its idle cut-off by itself) so the open span closes.
    settleAway(v, t, Math.min(t, endAt));
    v.clock.setVisible(false, t);
    v.ended = endAt;
    const engaged = v.clock.engagedMs(t);
    const anyItem = v.tracker.snapshot(t).some((i) => i.phase === 'seen' || i.phase === 'blocked') || [...v.items.values()].some((s) => s.forcedSeenAt !== undefined);
    const bounce = !v.emitted && endAt - v.startedAt < 1000 && engaged === 0 && !anyItem;
    if (!bounce) heartbeat(t, true);
    visit = null;
  }

  function visitRecord(v: Visit, t: number, b: RecordBase = base()): VisitRecord {
    const end = v.ended ?? t;
    const engaged = v.clock.engagedMs(t);
    const policy: TextPolicy = textPolicyFor(settings, v.domain, { adapter: !!v.adapter, article: v.pageType === 'article' });
    // A results page's title carries the query ("symptoms of … - Google Search"); keep it only under a `full` policy.
    const title = v.pageType === 'search' && policy !== 'full' ? '' : v.title;
    const text = applyPagePolicy(policy, title, v.adapter ? '' : v.excerpt, settings.caps);
    return stripUndefined({
      type: 'visit' as const,
      id: v.id,
      ...b,
      source: opts.source,
      url: v.url,
      domain: v.domain,
      title: text.title,
      excerpt: text.excerpt,
      word_count: v.wordCount,
      published_at: v.publishedAt,
      page_type: v.pageType,
      arrival: v.arrival,
      surface: v.surface?.id,
      started_at: v.startedAt,
      last_heartbeat_at: Math.min(t, end),
      ended_at: v.ended,
      open_ms: Math.max(0, end - v.startedAt),
      engaged_ms: Math.round(engaged),
      max_scroll_pct: Math.round(v.maxScroll),
      read_state: readState({ pageType: v.pageType, wordCount: v.wordCount, engagedMs: engaged, maxScrollPct: v.maxScroll }, settings.read),
      blocker_active: v.blockerActive,
      feed_mode: v.feedMode,
      text_truncated: text.truncated || undefined,
    });
  }

  function itemArrival(v: Visit, kind: string): Arrival {
    if (SERVED_KINDS.has(kind)) return 'served';
    if (v.surface) return v.surface.arrival;
    return v.arrival === 'chosen' || v.arrival === 'served' ? v.arrival : 'unknown';
  }

  function itemRecord(v: Visit, snap: TrackedItem, st: ItemState, b: RecordBase = base()): ItemRecord | null {
    const blocked = snap.phase === 'blocked';
    const seen = snap.phase === 'seen' || (!blocked && st.forcedSeenAt !== undefined);
    if (!blocked && !seen) return null;
    const kind = blocked ? st.blockedKind || st.kind : st.kind;
    const policy = textPolicyFor(settings, v.domain, { adapter: true, article: false });
    const text = blocked ? { truncated: false } : applyItemPolicy(policy, st.text, settings.caps);
    const firstSeen = blocked ? st.blockedAt ?? v.startedAt : Math.min(snap.firstSeenAt ?? Infinity, st.forcedSeenAt ?? Infinity);
    return stripUndefined({
      type: 'item' as const,
      id: st.recordId,
      ...b,
      visit_id: v.id,
      platform: v.adapter?.id ?? '',
      platform_item_id: snap.id,
      kind,
      surface: v.surface?.id,
      author: st.author,
      text: text.text,
      media_type: blocked ? undefined : st.media_type,
      first_seen_at: firstSeen,
      dwell_ms: blocked ? 0 : Math.round(snap.dwellMs),
      max_visible_pct: blocked ? 0 : snap.maxVisiblePct,
      action: st.action,
      arrival: itemArrival(v, kind),
      blocked_by: blocked ? snap.blockedBy : undefined,
      text_truncated: text.truncated || undefined,
      saved_at: st.savedAt,
      unsaved_at: st.unsavedAt,
      url: policy === 'none' ? undefined : st.savedUrl,
    });
  }

  function itemKey(r: ItemRecord): string {
    return [r.kind, r.author, r.text, r.media_type, r.dwell_ms, r.max_visible_pct, r.action, r.blocked_by, r.arrival, r.saved_at, r.unsaved_at, r.url].join('\u0001');
  }

  function emitItem(v: Visit, id: string, st: ItemState, b: RecordBase): void {
    const snap = v.tracker.get(id);
    const r = snap ? itemRecord(v, snap, st, b) : null;
    if (!r) return;
    const k = itemKey(r);
    if (k === st.lastSent) return;
    st.lastSent = k;
    emit(r);
  }

  /**
   * Emits the items whose record changed. `which` is one item's id, `all`, or `changed`: only the items the tracker or
   * the page scan marked since the last heartbeat. A long feed leaves thousands of items behind that no longer change,
   * and rebuilding each one's record every 15 s to find that out is the bulk of a heartbeat's work.
   */
  function emitItems(v: Visit, t: number, which: 'all' | 'changed' | { id: string }, b: RecordBase = base()): void {
    if (typeof which === 'object') {
      v.tracker.advance(t);
      const st = v.items.get(which.id);
      if (st) emitItem(v, which.id, st, b);
      return;
    }
    const changed = v.tracker.takeChanged(t);
    // Surface, arrival and settings (text policy, caps) go into every item's record: when one changes, all are looked at.
    const basis = `${v.surface?.id ?? ''}|${v.arrival}`;
    const all = which === 'all' || basis !== v.itemsBasis || settings !== v.itemsSettings;
    v.itemsBasis = basis;
    v.itemsSettings = settings;
    for (const [id, st] of v.items) if (all || changed.has(id) || v.dirtyItems.has(id)) emitItem(v, id, st, b);
    v.dirtyItems.clear();
  }

  function emitSpans(v: Visit, t: number, b: RecordBase = base()): void {
    for (const s of v.clock.drainClosedSpans(t)) {
      const r: FocusSpanRecord = { type: 'focus_span', id: ulid(s.start), ...b, visit_id: v.id, started_at: s.start, ended_at: s.end, kind: 'focused' };
      emit(r);
    }
  }

  /** Emit the visit, changed items and closed focus spans. */
  function heartbeat(t: number, force: boolean): void {
    const v = visit;
    if (!v) return;
    lastBeatAt = t;
    if (!v.ended) {
      settleAway(v, t);
      refreshPageInfo(v);
      readMarkers(v);
      measureScroll(v);
      scanItems(t);
    }
    if (!v.seen) return;
    // The same for every record of this heartbeat: built once.
    const b = base();
    const engaged = v.clock.engagedMs(t);
    const changed = engaged > v.lastEngagedMs || v.maxScroll > v.lastScrollSent || !v.emitted;
    if (force || changed) {
      v.lastEngagedMs = engaged;
      v.lastScrollSent = v.maxScroll;
      v.lastHeartbeatAt = t;
      v.emitted = true;
      emit(visitRecord(v, t, b));
    }
    // A forced heartbeat (the page is hidden or left, the host asked) looks at every item, so nothing is left unsent.
    if (v.adapter) emitItems(v, t, force ? 'all' : 'changed', b);
    emitSpans(v, t, b);
  }

  /** Re-evaluate exclusion, privacy, adapter, surface and URL; open/close visits as needed. */
  function checkPage(t: number, cause: 'route' | 'mutation' | 'settings' | 'definitions' | 'load'): void {
    const ps = pageState();
    lastHref = win.location.href;
    // A route that opens over the current page (X's photo viewer): keep the visit; overlay selectors pause dwell.
    if (
      ps.key !== currentKey && visit && !visit.ended && !ps.excluded && ps.adapter &&
      visit.adapter?.id === ps.adapter.id && ps.adapter.isOverlayPath(win.location.pathname)
    ) {
      updatePause(t);
      return;
    }
    if (ps.key === currentKey) {
      if (visit) {
        // A site with a definition changes its title as its pages load and move on; a visit an in-page navigation
        // opened is read here for the first time, once it has settled.
        if (visit.adapter || visit.unsettled) refreshPageInfo(visit);
        readMarkers(visit);
        updatePause(t);
        scanItems(t);
      }
      return;
    }
    const prev = visit;
    // The surface (e.g. X's For you / Following tab) settled before anything was sent: fix the visit in place.
    if (prev && !prev.emitted && !ps.excluded && ps.url === prev.url && ps.adapter === prev.adapter) {
      currentKey = ps.key;
      prev.key = ps.key;
      prev.surface = ps.surface;
      if (prev.arrivalSource !== 'marker') {
        const a = arrivalFor(ps, prev.cause, t, null);
        prev.arrival = a.arrival;
        prev.arrivalSource = a.source;
      }
      scanItems(t);
      return;
    }
    if (prev && lastClick?.itemId && lastClick.action === null && t - lastClick.at <= CLICK_NAV_MS && (cause === 'route' || cause === 'mutation')) {
      setAction(prev, lastClick.itemId, 'open', t, false);
    }
    // Moving to a page that is not recorded: a title that appeared in the last second may already be that page's
    // (some sites change the document before the address). The visit closes with the title it had before.
    if (prev && ps.excluded && prev.titleAt !== undefined && t - prev.titleAt < ROUTE_SETTLE_MS) prev.title = prev.titleBefore ?? '';
    endVisit(t);
    const navigated = cause === 'route' || cause === 'mutation';
    // Leaving a page that is not recorded (a private one, a sign-in page): the document still carries its title.
    // A title a recorded page on this document already had is the site's own, not that page's.
    const stale = navigated && excludedReason !== null && doc.title && doc.title !== lastRecordedTitle ? doc.title : undefined;
    currentKey = ps.key;
    excludedReason = ps.excluded;
    const visitCause = cause === 'load' && firstLoad ? 'load' : 'route';
    firstLoad = false;
    if (ps.excluded) return;
    openVisit(ps, visitCause, t, null, navigated);
    if (visit && stale !== undefined) visit.staleTitle = stale;
  }

  // ── items ──

  function scanItems(t: number): void {
    const v = visit;
    if (!v?.adapter || v.ended) return;
    const e = env();
    const found = v.adapter.extractItems(e);
    const current = new Set<Element>();
    for (const m of found) {
      current.add(m.el);
      const prevId = v.elId.get(m.el);
      if (prevId !== undefined && prevId !== m.id) v.tracker.hide(prevId, t);
      let st = v.items.get(m.id);
      if (!st) {
        st = { recordId: ulid(t), kind: m.kind, action: 'none' };
        v.items.set(m.id, st);
      }
      const [kind, author, text, media] = [st.kind, st.author, st.text, st.media_type];
      st.kind = m.kind || st.kind;
      if (m.author) st.author = m.author;
      if (m.text) st.text = m.text;
      if (m.media_type) st.media_type = m.media_type;
      if (st.kind !== kind || st.author !== author || st.text !== text || st.media_type !== media) v.dirtyItems.add(m.id);
      if (prevId !== m.id) {
        v.elId.set(m.el, m.id);
        v.tracker.mount(m.id, { kind: st.kind, author: st.author, text: st.text, mediaType: st.media_type });
        // A recycled element is already observed, and observing it again reports nothing: start over, so the new item
        // gets its own first measurement instead of waiting for the next scroll.
        if (prevId !== undefined) io?.unobserve(m.el);
        io?.observe(m.el);
      }
      // Quiet Feed: blocked iff the item or an ancestor carries data-ind-hidden.
      const hiddenBy = m.el.closest('[data-ind-hidden]');
      if (hiddenBy) {
        const snap = v.tracker.get(m.id);
        if (snap && snap.phase !== 'seen' && snap.phase !== 'blocked') {
          v.tracker.block(m.id, hiddenBy.getAttribute('data-ind-hidden') || 'unknown', { kind: st.kind, author: st.author }, t);
          if (v.tracker.get(m.id)?.phase === 'blocked') {
            st.blockedAt = t;
            st.blockedKind = hiddenBy.getAttribute('data-ind-kind') || undefined;
            v.dirtyItems.add(m.id);
          }
        }
      }
      const actEl = m.el.closest('[data-ind-action]');
      const act = actEl?.getAttribute('data-ind-action') ?? undefined;
      if (act !== st.markerAction) {
        st.markerAction = act;
        if (act && (ACTIONS as readonly string[]).includes(act)) setAction(v, m.id, act as ItemAction, t, true);
      }
    }
    for (const [el, id] of v.elId) {
      if (current.has(el)) continue;
      io?.unobserve(el);
      v.elId.delete(el);
      let stillMounted = false;
      for (const other of v.elId.values()) if (other === id) stillMounted = true;
      if (!stillMounted) v.tracker.hide(id, t);
    }
  }

  function setAction(v: Visit, id: string, action: ItemAction, t: number, emitNow: boolean): void {
    const st = v.items.get(id);
    if (!st) return;
    if (action === 'save' && st.action !== 'save') st.preSaveAction = st.action;
    st.action = action;
    const snap = v.tracker.get(id);
    if (snap && snap.phase !== 'seen' && snap.phase !== 'blocked' && st.forcedSeenAt === undefined) st.forcedSeenAt = t;
    v.dirtyItems.add(id);
    if (emitNow && visit === v) emitItems(v, t, { id });
  }

  /** A save: Quiet Feed's (recordSave), or a press on the site's own bookmark button. */
  function markSaved(v: Visit, id: string, at: number, t: number, url?: string): void {
    const st = v.items.get(id);
    if (!st) return;
    // A save after an Undo must read as later than it (the server keeps a save only if it is newer than the last undo).
    st.savedAt = st.unsavedAt !== undefined ? Math.max(at, st.unsavedAt + 1) : at;
    st.unsavedAt = undefined;
    if (url) st.savedUrl = url;
    setAction(v, id, 'save', t, true);
  }

  /** Takes a save back. With the site's own button the save may be from an earlier visit: the server matches the post. */
  function markUnsaved(v: Visit, id: string, at: number, t: number): void {
    const st = v.items.get(id);
    if (!st) return;
    // Later than the save it takes back, whatever the clocks say, so the server lets it win.
    st.unsavedAt = st.savedAt !== undefined ? Math.max(at, st.savedAt + 1) : at;
    st.savedAt = undefined;
    st.savedUrl = undefined;
    // Back to the action before the save; an action taken since (a like after the save) stays.
    setAction(v, id, st.action === 'save' ? st.preSaveAction ?? 'none' : st.action, t, true);
    st.preSaveAction = undefined;
  }

  function onIntersect(entries: IntersectionObserverEntry[]): void {
    const v = visit;
    if (!v) return;
    const t = now();
    settleAway(v, t);
    const vpFallback = (win.innerWidth || 0) * (win.innerHeight || 0);
    for (const e of entries) {
      const id = v.elId.get(e.target);
      if (id === undefined) continue;
      const ir = e.intersectionRect;
      const br = e.boundingClientRect;
      const rb = e.rootBounds;
      v.tracker.observe(
        id,
        {
          visibleArea: e.isIntersecting ? ir.width * ir.height : 0,
          itemArea: br.width * br.height,
          viewportArea: rb ? rb.width * rb.height : vpFallback,
        },
        t,
      );
    }
  }

  // ── events ──

  function activity(t: number): void {
    const v = visit;
    if (v && v.emitted && t - Math.max(v.lastActiveAt, v.lastHeartbeatAt ?? 0) > settings.thresholds.visit_close_ms) {
      // The server closed this visit after 30 min of silence; start a fresh one for the same page.
      const ps = pageState();
      endVisit(t, Math.max(v.lastActiveAt, v.lastHeartbeatAt ?? v.startedAt));
      if (!ps.excluded) openVisit(ps, 'resume', t, v);
      return;
    }
    if (v) {
      // Before this input counts: if the clock had gone idle, the items stopped then, not now.
      settleAway(v, t);
      v.clock.input(t);
      if (visible() && focused()) v.lastActiveAt = t;
      if (away) updatePause(t);
    }
  }

  function onInput(ev: Event): void {
    const t = now();
    if (ev.type === 'pointermove') {
      if (t - lastPointerMove < 1000) return;
      lastPointerMove = t;
    }
    activity(t);
    if ((ev.type === 'scroll' || ev.type === 'wheel' || ev.type === 'touchmove' || ev.type === 'keydown') && visit && t - lastScrollMeasure > 250) {
      lastScrollMeasure = t;
      measureScroll(visit);
    }
  }

  function onVisibility(): void {
    const t = now();
    // First time a background-loaded tab is shown: the visit starts now.
    if (visit && !visit.seen && !visit.ended && visible()) {
      visit.seen = true;
      visit.id = ulid(t);
      visit.startedAt = t;
      visit.lastActiveAt = t;
    }
    if (visible()) activity(t);
    if (!visit) return;
    visit.clock.setVisible(visible(), t);
    if (visible() && focused()) visit.clock.input(t);
    updatePause(t);
    if (!visible()) heartbeat(t, true);
  }

  function setFocus(f: boolean): void {
    const t = now();
    docFocused = f;
    if (focused()) activity(t);
    if (!visit) return;
    visit.clock.setFocused(focused(), t);
    if (focused() && visible()) visit.clock.input(t);
    updatePause(t);
  }

  function itemElementFor(target: Element): [Element, string] | null {
    const v = visit;
    if (!v) return null;
    for (let n: Element | null = target; n; n = n.parentElement) {
      const id = v.elId.get(n);
      if (id !== undefined) return [n, id];
    }
    return null;
  }

  function onClick(ev: Event): void {
    const t = now();
    let target = ev.target as Node | null;
    if (target && target.nodeType !== 1) target = target.parentNode;
    if (!target || target.nodeType !== 1) return;
    const el = target as Element;
    const link = !!el.closest('a[href]');
    // Only a primary click presses a button. A middle or right click (auxclick) still counts for links it opens.
    const primary = ev.type === 'click' && !((ev as MouseEvent).button > 0);
    activity(t);
    const v = visit;
    const hit = v ? itemElementFor(el) : null;
    if (!v || !hit) {
      lastClick = { at: t, action: null, link };
      return;
    }
    const [itemEl, id] = hit;
    const action = v.adapter?.actionFor(el, itemEl) ?? null;
    const st = v.items.get(id);
    lastClick = { at: t, itemId: id, arrival: st ? itemArrival(v, st.kind) : undefined, action, link };
    // The site's own bookmark button is a save like Quiet Feed's, and pressing it off takes the save back.
    if (action === 'save' || action === 'unsave') {
      if (!primary) return;
      if (action === 'save') markSaved(v, id, t, t);
      else markUnsaved(v, id, t, t);
    } else if (action) setAction(v, id, action, t, true);
  }

  function onRoute(): void {
    if (!started) return;
    if (win.location.href === lastHref) return;
    checkPage(now(), 'route');
  }

  function onMutations(): void {
    pageDirty = true;
    if (mutationTimer !== null) return;
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      if (started) checkPage(now(), 'mutation');
    }, MUTATION_DEBOUNCE_MS);
  }

  function onPageHide(): void {
    const t = now();
    endVisit(t);
    currentKey = '';
  }

  function onPageShow(ev: Event): void {
    if ((ev as PageTransitionEvent).persisted && !visit) {
      firstLoad = false;
      checkPage(now(), 'route');
    }
  }

  function tick(): void {
    if (!started) return;
    const t = now();
    if (win.location.href !== lastHref) checkPage(t, 'route');
    const v = visit;
    if (v && !v.ended) {
      // Looked for only once the idle cut-off is near: until then input alone keeps the items running.
      if (t >= v.clock.idleAt() - 2 * TICK_MS && mediaPlaying()) lastMediaAt = t;
      settleAway(v, t);
      // A gap that was shorter than the idle cut-off is over: the items run again unless something else pauses them.
      if (away && t <= quietAt(v)) updatePause(t);
      if (v.unsettled) refreshPageInfo(v);
    }
    if (t - lastBeatAt >= HEARTBEAT_MS) heartbeat(t, false);
  }

  function listen(target: EventTarget | undefined | null, type: string, fn: (e: Event) => void, options: AddEventListenerOptions = { capture: true, passive: true }): void {
    if (!target) return;
    target.addEventListener(type, fn, options);
    cleanups.push(() => target.removeEventListener(type, fn, options));
  }

  function patchHistory(): void {
    const h = win.history as History & Record<string, unknown>;
    for (const name of ['pushState', 'replaceState'] as const) {
      const orig = h[name] as (...a: unknown[]) => unknown;
      if (typeof orig !== 'function') continue;
      const wrapped = function (this: History, ...args: unknown[]) {
        const r = orig.apply(this, args);
        try {
          onRoute();
        } catch {
          /* never break the page's navigation */
        }
        return r;
      };
      h[name] = wrapped;
      cleanups.push(() => {
        if (h[name] === wrapped) h[name] = orig;
      });
    }
  }

  // ── public API ──

  const api: Collector = {
    start() {
      if (started || waitForRoot || waitForRootTimer) return;
      if (!doc.documentElement) {
        // Injected before the parser created <html>: start as soon as it exists.
        const go = () => {
          if (!doc.documentElement) return;
          waitForRoot?.disconnect();
          waitForRoot = null;
          if (waitForRootTimer !== null) clearInterval(waitForRootTimer);
          waitForRootTimer = null;
          api.start();
        };
        const MO0 = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
        if (MO0) {
          waitForRoot = new MO0(go);
          waitForRoot.observe(doc, { childList: true });
        } else waitForRootTimer = setInterval(go, 50);
        return;
      }
      started = true;
      const t = now();
      for (const type of ['scroll', 'wheel', 'keydown', 'pointerdown', 'pointermove', 'touchstart', 'touchmove', 'mousedown']) listen(doc, type, onInput);
      listen(doc, 'visibilitychange', onVisibility, { capture: false, passive: true });
      listen(win, 'focus', () => setFocus(true));
      listen(win, 'blur', (e) => {
        if (e.target !== win && e.target !== doc) return;
        // A click into an embedded frame (a video player, a comment box) blurs the window too, but the page still has
        // the focus. The document knows which it was once the browser has moved the focus: ask it on the next task.
        blurTimer ??= setTimeout(() => {
          blurTimer = null;
          if (started) setFocus(typeof doc.hasFocus === 'function' ? doc.hasFocus() : false);
        }, 0);
      });
      listen(doc, 'click', onClick);
      listen(doc, 'auxclick', onClick);
      listen(win, 'popstate', onRoute, { capture: false, passive: true });
      listen(win, 'hashchange', onRoute, { capture: false, passive: true });
      listen(win, 'pagehide', onPageHide, { capture: false, passive: true });
      listen(win, 'pageshow', onPageShow, { capture: false, passive: true });
      listen((win as unknown as { navigation?: EventTarget }).navigation, 'currententrychange', onRoute, { capture: false, passive: true });
      patchHistory();
      const IO = (win as unknown as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
      if (IO) io = new IO(onIntersect, { threshold: IO_THRESHOLDS });
      const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
      if (MO) {
        mo = new MO(onMutations);
        mo.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: MARKER_ATTRS, characterData: false });
      }
      ticker = setInterval(tick, TICK_MS);
      checkPage(t, 'load');
    },

    setHints(h) {
      const t = now();
      const wasFocused = focused();
      hints = { ...hints, ...h };
      if (visit) {
        if (focused() !== wasFocused) {
          if (focused()) activity(t);
          visit.clock.setFocused(focused(), t);
          if (focused() && visible()) visit.clock.input(t);
          updatePause(t);
        }
        // A late transition / opener hint can still improve a weak arrival on the first page load.
        if (visit.cause === 'load' && (visit.arrivalSource === 'none' || visit.arrivalSource === 'nav') && ('openerItem' in h || 'transition' in h)) {
          const a = arrivalFor(pageState(), 'load', t, null);
          if (a.source === 'opener' || a.source === 'nav') {
            visit.arrival = a.arrival;
            visit.arrivalSource = a.source;
          }
        }
      }
    },

    updateSettings(s) {
      settings = resolveSettings(s);
      if (!started) return;
      const t = now();
      if (visit) visit.clock.setIdleCutoff(visit.pageType === 'article' ? settings.thresholds.idle_article_ms : settings.thresholds.idle_ms, t);
      checkPage(t, 'settings');
    },

    updateDefinitions(defs) {
      setDefinitions(defs);
      if (started) checkPage(now(), 'definitions');
    },

    flush(reason) {
      if (!started) return;
      const t = now();
      if (win.location.href !== lastHref) checkPage(t, 'route');
      // A history update (pages can fire many a second) only needs the URL check above, not a forced record.
      if (reason === 'route') return;
      heartbeat(t, true);
    },

    stop() {
      waitForRoot?.disconnect();
      waitForRoot = null;
      if (waitForRootTimer !== null) clearInterval(waitForRootTimer);
      waitForRootTimer = null;
      if (!started) return;
      endVisit(now());
      started = false;
      for (const c of cleanups.splice(0)) c();
      io?.disconnect();
      mo?.disconnect();
      io = null;
      mo = null;
      if (ticker !== null) clearInterval(ticker);
      if (mutationTimer !== null) clearTimeout(mutationTimer);
      if (blurTimer !== null) clearTimeout(blurTimer);
      ticker = null;
      mutationTimer = null;
      blurTimer = null;
      currentKey = '';
    },

    recordSave(save) {
      const v = visit;
      if (!started || !v || v.ended || !v.adapter || typeof save?.item_id !== 'string') return false;
      const st = v.items.get(save.item_id);
      if (!st) return false;
      const t = now();
      let url: string | undefined;
      try {
        const u = new URL(String(save.url));
        // Only a plain https link on the site itself is kept (0.1.12): no port, no user, no other scheme.
        if (u.protocol === 'https:' && !u.port && !u.username && !u.password && v.adapter.matchesHost(u.hostname)) url = normalizeUrl(u.href, []) || undefined;
      } catch {
        /* no usable link: still a save */
      }
      const at = typeof save.at === 'number' && Number.isFinite(save.at) ? save.at : t;
      markSaved(v, save.item_id, at, t, url);
      return true;
    },

    recordUnsave(unsave) {
      const v = visit;
      if (!started || !v || v.ended || !v.adapter || typeof unsave?.item_id !== 'string') return false;
      const st = v.items.get(unsave.item_id);
      if (!st || (st.savedAt === undefined && st.action !== 'save')) return false;
      const t = now();
      const at = typeof unsave.at === 'number' && Number.isFinite(unsave.at) ? unsave.at : t;
      markUnsaved(v, unsave.item_id, at, t);
      return true;
    },

    itemFor(el) {
      const v = visit;
      if (!v?.adapter || !el) return null;
      const hit = itemElementFor(el);
      if (!hit) return null;
      const st = v.items.get(hit[1]);
      return { platform: v.adapter.id, platform_item_id: hit[1], arrival: itemArrival(v, st?.kind ?? 'other') };
    },

    debug() {
      const t = now();
      const v = visit;
      const items: ItemRecord[] = [];
      if (v?.adapter) {
        settleAway(v, t);
        for (const snap of v.tracker.snapshot(t)) {
          const st = v.items.get(snap.id);
          const r = st ? itemRecord(v, snap, st) : null;
          if (r) items.push(r);
        }
      }
      return {
        visit: v ? visitRecord(v, t) : null,
        items,
        excluded: excludedReason !== null,
        reason: excludedReason,
        surface: v?.surface?.id ?? null,
        layout: v?.layout ?? null,
        adapter: v?.adapter?.id ?? null,
        page_type: v?.pageType ?? null,
        rejected_definitions: rejected,
      };
    },
  };
  return api;
}
