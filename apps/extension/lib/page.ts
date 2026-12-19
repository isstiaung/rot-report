// Helpers for the popup and the options page.
import { browser } from 'wxt/browser';
import { RecordBuffer } from './buffer';
import { Db } from './idb';
import { syncOnce } from './sync';
import { getConfig, getStatus, patchStatus } from './store';
import type { ActionResult, ToSw } from './types';
import './page.css';

export function $(sel: string): HTMLElement {
  const el = document.querySelector(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el as HTMLElement;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return ms > 0 ? '<1m' : '0m';
  const h = Math.floor(m / 60);
  return h ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${m}m`;
}

/** Counts grouped the way the browser locale does it: 12,843 in en-US, 1,28,431 in en-IN. */
export function fmtCount(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString() : '—';
}

export function fmtAgo(ms?: number, now = Date.now()): string {
  if (!ms) return 'never';
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return `in ${fmtAgo(now - (ms - now), now).replace(' ago', '')}`;
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  if (d < 7) return d === 1 ? '1 day ago' : `${d} days ago`;
  return fmtWhen(ms);
}

export function fmtWhen(ms?: number): string {
  return ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

/**
 * Which cards a page showed last time (and, for the options page, the connection's own text, which rarely changes),
 * kept in the page's own localStorage because that can be read synchronously, before the first paint (storage.local
 * and IndexedDB can't): public/layout.js reads it in <head>. A page draws the same thing straight away and corrects
 * it only if the reads say otherwise, which happens when the state really changed (paired, disconnected, re-pair).
 */
export function lastLayout<T extends Record<string, unknown>>(page: string): Partial<T> | null {
  try {
    return JSON.parse(localStorage.getItem(`layout:${page}`) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Once main.ts has set the cards' classes itself: drop public/layout.js's marks, so the classes alone decide. */
export function clearLayoutMarks(): void {
  for (const k of ['paired', 'pair', 'conn']) document.documentElement.removeAttribute(`data-${k}`);
}

/** The status pill's last text and class: public/layout.js puts them back, so the pill opens at the width it will have
 *  ("not connected" is wider than the "…" in the HTML). */
export type Pill = [text: string, className: string];

/** The HTML of elements filled in after the reads, by id, as last drawn: public/layout.js puts it back before the first
 *  paint, so they open at the height they will most likely have instead of growing from "—" when the values arrive. */
export function snapshot(ids: readonly string[]): Record<string, string> {
  return Object.fromEntries(ids.map((id) => [id, document.getElementById(id)?.innerHTML ?? '']));
}

export function saveLayout(page: string, layout: Record<string, unknown>): void {
  try {
    localStorage.setItem(`layout:${page}`, JSON.stringify(layout));
  } catch {
    /* storage off: the next open draws the default first, as before */
  }
}

/** Message the service worker. */
export async function ask<T = ActionResult>(msg: ToSw): Promise<T> {
  return (await browser.runtime.sendMessage(msg)) as T;
}

/**
 * "Sync now" from a page. Goes through the service worker; if messaging is broken (seen on early
 * Android builds) the page uploads the shared IndexedDB buffer itself.
 */
export async function syncNow(): Promise<ActionResult> {
  try {
    const r = await ask({ type: 'syncNow' });
    if (r) return r;
  } catch {
    /* fall through */
  }
  const out = await syncOnce({ buffer: new RecordBuffer(new Db()), fetch: (...a) => fetch(...a), getConfig, getStatus, setStatus: patchStatus, now: Date.now }, { force: true });
  return { ok: out.kind === 'ok' || (out.kind === 'skipped' && out.reason === 'empty'), outcome: out, fromPage: true };
}

export async function openUrl(url: string): Promise<void> {
  try {
    await browser.tabs.create({ url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

export async function openOptions(): Promise<void> {
  try {
    await browser.runtime.openOptionsPage();
  } catch {
    await openUrl(browser.runtime.getURL('/options.html'));
  }
}

export async function bufferedCount(): Promise<number> {
  try {
    return await new RecordBuffer(new Db()).count();
  } catch {
    return 0;
  }
}
