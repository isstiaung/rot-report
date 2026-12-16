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
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

export function fmtAgo(ms?: number, now = Date.now()): string {
  if (!ms) return 'never';
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return `in ${fmtAgo(now - (ms - now), now).replace(' ago', '')}`;
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleString();
}

export function fmtWhen(ms?: number): string {
  return ms ? new Date(ms).toLocaleString() : '—';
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
