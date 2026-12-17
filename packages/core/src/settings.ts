/** DeviceSettings (spec/api.md) and the core defaults that fill anything missing. */
import { DEFAULT_ITEM_THRESHOLDS, type ItemThresholds } from './item-tracker';
import { DEFAULT_READ_THRESHOLDS, type ReadThresholds } from './read-state';
import { effectiveCaps, type Caps, type TextPolicy } from './text';
import type { ExclusionSettings } from './url';

export interface Thresholds {
  idle_ms: number;
  idle_article_ms: number;
  wpm: number;
  read_time_frac: number;
  read_scroll_pct: number;
  partial_time_frac: number;
  partial_scroll_pct: number;
  seen_visible_frac: number;
  seen_after_ms: number;
  visit_close_ms: number;
}

export interface Tombstone {
  target_type: 'visit' | 'domain' | 'account' | 'day' | 'all';
  target?: string;
  at: number;
}

export interface DeviceSettings {
  version: number;
  thresholds: Partial<Thresholds>;
  exclusions: { extra_hosts?: string[]; allowed_hosts?: string[] };
  text_policy: { default?: TextPolicy; domains?: Record<string, TextPolicy> };
  caps: { item_text?: number; excerpt?: number; title?: number };
  tombstones: Tombstone[];
  /** Newest client releases the server knows of, so a client that can't self-update can say so (spec/api.md). */
  client_updates?: { extension?: { latest: string; url?: string } };
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  idle_ms: 30_000,
  idle_article_ms: 90_000,
  wpm: DEFAULT_READ_THRESHOLDS.wpm,
  read_time_frac: DEFAULT_READ_THRESHOLDS.readTimeFrac,
  read_scroll_pct: DEFAULT_READ_THRESHOLDS.readScrollPct,
  partial_time_frac: DEFAULT_READ_THRESHOLDS.partialTimeFrac,
  partial_scroll_pct: DEFAULT_READ_THRESHOLDS.partialScrollPct,
  seen_visible_frac: DEFAULT_ITEM_THRESHOLDS.visibleFrac,
  seen_after_ms: DEFAULT_ITEM_THRESHOLDS.seenAfterMs,
  visit_close_ms: 30 * 60_000,
};

export interface ResolvedSettings {
  thresholds: Thresholds;
  read: ReadThresholds;
  item: ItemThresholds;
  exclusions: ExclusionSettings;
  textPolicy: { default: TextPolicy; domains: Record<string, TextPolicy> };
  caps: Caps;
}

const POLICIES: readonly TextPolicy[] = ['full', 'title_only', 'none'];

function num(v: unknown, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

export function resolveSettings(s: Partial<DeviceSettings> | undefined = {}): ResolvedSettings {
  const t = s?.thresholds ?? {};
  const d = DEFAULT_THRESHOLDS;
  const thresholds: Thresholds = {
    idle_ms: num(t.idle_ms, d.idle_ms, 1000),
    idle_article_ms: num(t.idle_article_ms, d.idle_article_ms, 1000),
    wpm: num(t.wpm, d.wpm, 1),
    read_time_frac: num(t.read_time_frac, d.read_time_frac, 0, 10),
    read_scroll_pct: num(t.read_scroll_pct, d.read_scroll_pct, 0, 100),
    partial_time_frac: num(t.partial_time_frac, d.partial_time_frac, 0, 10),
    partial_scroll_pct: num(t.partial_scroll_pct, d.partial_scroll_pct, 0, 100),
    seen_visible_frac: num(t.seen_visible_frac, d.seen_visible_frac, 0.01, 1),
    seen_after_ms: num(t.seen_after_ms, d.seen_after_ms, 0),
    visit_close_ms: num(t.visit_close_ms, d.visit_close_ms, 60_000),
  };
  const tp = s?.text_policy ?? {};
  const domains: Record<string, TextPolicy> = {};
  for (const [k, v] of Object.entries(tp.domains ?? {})) if (POLICIES.includes(v)) domains[k.toLowerCase().replace(/^www\./, '')] = v;
  const c = s?.caps ?? {};
  return {
    thresholds,
    read: {
      wpm: thresholds.wpm,
      minWords: DEFAULT_READ_THRESHOLDS.minWords,
      readTimeFrac: thresholds.read_time_frac,
      readScrollPct: thresholds.read_scroll_pct,
      partialTimeFrac: thresholds.partial_time_frac,
      partialScrollPct: thresholds.partial_scroll_pct,
    },
    item: { visibleFrac: thresholds.seen_visible_frac, seenAfterMs: thresholds.seen_after_ms },
    exclusions: { extraExcludedHosts: s?.exclusions?.extra_hosts ?? [], allowedHosts: s?.exclusions?.allowed_hosts ?? [] },
    textPolicy: { default: tp.default && POLICIES.includes(tp.default) ? tp.default : 'title_only', domains },
    caps: effectiveCaps({ itemText: c.item_text, excerpt: c.excerpt, title: c.title }),
  };
}

/**
 * D-7: a per-domain policy wins (host or a parent domain); else `full` for adapter sites and article pages;
 * else the settings default (`title_only` unless changed).
 */
export function textPolicyFor(s: ResolvedSettings, domain: string, kind: { adapter: boolean; article: boolean }): TextPolicy {
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const p = s.textPolicy.domains[parts.slice(i).join('.')];
    if (p) return p;
  }
  if (kind.adapter || kind.article) return 'full';
  return s.textPolicy.default;
}
