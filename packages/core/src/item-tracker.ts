/**
 * Item-seen state machine (PRD §6.5), keyed by platform_item_id so recycled or re-mounted DOM nodes merge.
 * Pure: the host feeds it visibility measurements (from IntersectionObserver) and Quiet Feed block markers
 * (from MutationObserver) with explicit timestamps.
 */

export interface ItemThresholds {
  /** Visible when ≥ this share of the item, or of the viewport for tall items, is on screen. */
  visibleFrac: number;
  /** Held visible this long → seen. */
  seenAfterMs: number;
}

export const DEFAULT_ITEM_THRESHOLDS: ItemThresholds = { visibleFrac: 0.5, seenAfterMs: 1000 };

export interface ItemMeta {
  kind: string;
  author?: string;
  text?: string;
  mediaType?: string;
}

export interface Visibility {
  /** Visible area of the item in px². */
  visibleArea: number;
  itemArea: number;
  viewportArea: number;
}

export type ItemPhase = 'present' | 'visible' | 'seen' | 'blocked';

export interface TrackedItem {
  id: string;
  meta: ItemMeta;
  phase: ItemPhase;
  firstSeenAt?: number;
  dwellMs: number;
  maxVisiblePct: number;
  blockedBy?: string;
  /** While visible: when the current visible run started (for the 1 s hold). */
  visibleSince?: number;
  /** While seen and visible and not paused: when dwell was last accounted. */
  dwellFrom?: number;
  isVisible: boolean;
  /** Sightings across mounts. */
  mounts: number;
}

/** Visible when visible area ≥ min(frac × item, frac × viewport). Returns [isVisible, pct of item visible]. */
export function isVisibleEnough(v: Visibility, frac: number): [boolean, number] {
  if (v.itemArea <= 0 || v.viewportArea <= 0) return [false, 0];
  const need = Math.min(frac * v.itemArea, frac * v.viewportArea);
  const pct = Math.min(100, (v.visibleArea / v.itemArea) * 100);
  return [v.visibleArea > 0 && v.visibleArea >= need, pct];
}

export class ItemTracker {
  private items = new Map<string, TrackedItem>();
  private paused = false;
  /** Items whose phase, dwell, visibility or meta may have changed since `takeChanged` last ran. */
  private changed = new Set<string>();

  constructor(private t: ItemThresholds = DEFAULT_ITEM_THRESHOLDS) {}

  /** An element for this item mounted (again). Meta from the latest mount wins for empty fields. */
  mount(id: string, meta: ItemMeta): TrackedItem {
    let it = this.items.get(id);
    if (!it) {
      it = { id, meta, phase: 'present', dwellMs: 0, maxVisiblePct: 0, isVisible: false, mounts: 0 };
      this.items.set(id, it);
    } else {
      it.meta = { ...meta, ...stripEmpty(it.meta) };
    }
    it.mounts++;
    this.changed.add(id);
    return it;
  }

  /** Quiet Feed hid it (`data-ind-hidden`). Only marker-hidden elements count as blocked. */
  block(id: string, filterId: string, meta: ItemMeta, now?: number): void {
    const it = this.items.get(id) ?? this.mount(id, meta);
    if (now !== undefined) this.settle(it, now); // a 1 s hold that completed before the marker counts as seen
    if (it.phase === 'seen') return; // already seen before it was hidden: keep it as seen
    it.phase = 'blocked';
    it.blockedBy = filterId;
    this.changed.add(id);
    it.isVisible = false;
    it.visibleSince = undefined;
  }

  /** The element unmounted or scrolled fully away. */
  hide(id: string, now: number): void {
    const it = this.items.get(id);
    if (!it) return;
    this.settleDwell(it, now);
    it.isVisible = false;
    it.visibleSince = undefined;
    if (it.phase === 'visible') it.phase = 'present';
  }

  observe(id: string, v: Visibility, now: number): void {
    const it = this.items.get(id);
    if (!it || it.phase === 'blocked') return;
    this.changed.add(id);
    this.settle(it, now);
    const [vis, pct] = isVisibleEnough(v, this.t.visibleFrac);
    it.maxVisiblePct = Math.max(it.maxVisiblePct, Math.round(pct));
    if (vis && !it.isVisible) {
      it.isVisible = true;
      if (it.phase === 'present') {
        it.phase = 'visible';
        it.visibleSince = now;
      }
      if (it.phase === 'seen' && !this.paused) it.dwellFrom = now;
    } else if (!vis && it.isVisible) {
      this.settleDwell(it, now);
      it.isVisible = false;
      it.visibleSince = undefined;
      if (it.phase === 'visible') it.phase = 'present';
    }
  }

  /** Page hidden, window blurred, or an overlay (modal, image viewer) is open: dwell stops, the 1 s hold restarts. */
  setPaused(paused: boolean, now: number): void {
    if (paused === this.paused) return;
    for (const it of this.items.values()) {
      if (paused) {
        this.settle(it, now);
        this.settleDwell(it, now);
        if (it.phase === 'visible') it.visibleSince = undefined;
      } else if (it.isVisible) {
        if (it.phase === 'seen') it.dwellFrom = now;
        if (it.phase === 'visible') it.visibleSince = now;
      }
    }
    this.paused = paused;
  }

  /** Bring every item up to `now` (promote holds to seen, accrue dwell) without copying anything. */
  advance(now: number): void {
    for (const it of this.items.values()) this.settle(it, now);
    for (const it of this.items.values()) {
      if (it.dwellFrom !== undefined) {
        it.dwellMs += now - it.dwellFrom;
        it.dwellFrom = now;
        this.changed.add(it.id);
      }
    }
  }

  /** `advance`, then a copy of every item. */
  snapshot(now: number): TrackedItem[] {
    this.advance(now);
    return [...this.items.values()].map((it) => ({ ...it, meta: { ...it.meta } }));
  }

  /**
   * `advance`, then the ids of the items that may have changed since this was last called (read them with `get`).
   * A long feed leaves thousands of items behind that no longer change: a host need not look at them again.
   */
  takeChanged(now: number): Set<string> {
    this.advance(now);
    const ids = this.changed;
    this.changed = new Set();
    return ids;
  }

  get(id: string): TrackedItem | undefined {
    return this.items.get(id);
  }

  /** Promote visible → seen once held long enough (unpaused). Dwell starts at the moment it became seen. */
  private settle(it: TrackedItem, now: number): void {
    if (it.phase !== 'visible' || it.visibleSince === undefined || this.paused) return;
    const seenAt = it.visibleSince + this.t.seenAfterMs;
    if (now >= seenAt) {
      it.phase = 'seen';
      it.firstSeenAt = seenAt;
      this.changed.add(it.id);
      it.dwellMs += this.t.seenAfterMs; // the hold counts as dwell
      it.dwellFrom = seenAt;
      it.visibleSince = undefined;
    }
  }

  private settleDwell(it: TrackedItem, now: number): void {
    this.settle(it, now);
    if (it.dwellFrom !== undefined) {
      it.dwellMs += Math.max(0, now - it.dwellFrom);
      it.dwellFrom = undefined;
      this.changed.add(it.id);
    }
  }
}

function stripEmpty(m: ItemMeta): Partial<ItemMeta> {
  return Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined && v !== '')) as Partial<ItemMeta>;
}
