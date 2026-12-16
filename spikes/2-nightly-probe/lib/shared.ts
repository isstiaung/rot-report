// Shared types and helpers. The service worker is the only writer of
// `probes`, `events` and `sessions` in chrome.storage.local (it serializes
// writes); pages and content scripts send it messages. If messaging fails,
// they write to `fallback` directly so the failure itself is visible.
import { browser } from 'wxt/browser';

export type Status = 'pass' | 'fail' | 'partial' | 'pending' | 'info';

export interface Probe {
  id: string;
  label: string;
  status: Status;
  details: string;
  firstAt: number;
  updatedAt: number;
  count: number;
}

export interface LogEvent {
  t: number;
  src: string; // sw | cs:<site> | page:<name>
  type: string;
  data?: unknown;
}

export interface SwSession {
  bootId: string;
  startedAt: number;
  lastSeenAt: number;
  events: number;
  lastEvent: string;
}

export interface Settings {
  fetchUrl: string;
  fabEnabled: boolean;
  scrub: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  fetchUrl: '',
  fabEnabled: true,
  scrub: true,
};

export const MAX_EVENTS = 500;
export const MAX_SESSIONS = 100;
export const MAX_CAPTURES = 10;

export const K = {
  probes: 'probes',
  events: 'events',
  sessions: 'sessions',
  settings: 'settings',
  fallback: 'fallback',
} as const;

// ---- messages ---------------------------------------------------------

export type Msg =
  | { type: 'probe'; id: string; label: string; status: Status; details: string; bump?: boolean }
  | { type: 'event'; src: string; evType: string; data?: unknown }
  | { type: 'cs:hello'; site: string; info: Record<string, unknown>; sentAt: number }
  | { type: 'cs:counts'; site: string; counts: Record<string, number>; reason: string }
  | { type: 'fixture'; site: string; filename: string; html: string; meta: FixtureMeta }
  | { type: 'rerun' }
  | { type: 'fetch-now' }
  | { type: 'ping'; sentAt: number }
  | { type: 'capture' };

export interface FixtureMeta {
  url: string;
  site: string;
  layout: 'mobile' | 'desktop';
  viewport: string;
  dpr: number;
  userAgent: string;
  capturedAt: string;
  scrub: boolean;
  bytes: number;
}

export interface CaptureRecord extends FixtureMeta {
  id: string;
  filename: string;
  html: string;
  storedAt: number;
}

export async function getSettings(): Promise<Settings> {
  const r = await browser.storage.local.get(K.settings);
  return { ...DEFAULT_SETTINGS, ...((r[K.settings] as Partial<Settings>) ?? {}) };
}

/** Send a message to the SW; on failure, record into storage.local `fallback`. */
export async function send<T = unknown>(msg: Msg, src: string): Promise<T | undefined> {
  try {
    return (await browser.runtime.sendMessage(msg)) as T;
  } catch (e) {
    try {
      const r = await browser.storage.local.get(K.fallback);
      const list = ((r[K.fallback] as LogEvent[]) ?? []).slice(-99);
      list.push({ t: Date.now(), src, type: 'sendMessage-failed', data: { msgType: msg.type, error: String(e) } });
      await browser.storage.local.set({ [K.fallback]: list });
    } catch {
      /* nothing else to try */
    }
    return undefined;
  }
}

export function probeMsg(id: string, label: string, status: Status, details: string, bump = false): Msg {
  return { type: 'probe', id, label, status, details, bump };
}

export function errStr(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}

export function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    if (!/^(https?|chrome-extension):$/.test(u.protocol)) return `${u.protocol}${u.pathname}`;
    return u.origin + u.pathname;
  } catch {
    return url.split(/[?#]/)[0] ?? url;
  }
}

export function siteOf(host: string): string {
  if (host === 'x.com' || host.endsWith('.x.com')) return 'x';
  if (host.endsWith('instagram.com')) return 'ig';
  if (host === 'news.ycombinator.com') return 'hn';
  return host.replace(/[^a-z0-9.-]/gi, '_');
}

export function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function fmtTime(t?: number): string {
  if (!t) return '';
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
