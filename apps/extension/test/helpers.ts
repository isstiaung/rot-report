import type { FocusSpanRecord, ItemRecord, VisitRecord } from '@rot-report/core';
import { Db } from '../lib/idb';

let n = 0;
export const freshDb = () => new Db(indexedDB, `test-${Date.now()}-${n++}`);

const base = { schema_version: 1, collector_version: '0.1.0', device_id: 'DEV', tz: 'UTC', utc_offset_min: 0 };

export function visit(p: Partial<VisitRecord> = {}): VisitRecord {
  return {
    ...base,
    type: 'visit',
    id: 'V1',
    source: 'extension',
    url: 'https://example.com/a',
    domain: 'example.com',
    title: 'A',
    excerpt: '',
    word_count: 0,
    page_type: 'other',
    arrival: 'unknown',
    started_at: Date.UTC(2026, 11, 16, 10),
    last_heartbeat_at: Date.UTC(2026, 11, 16, 10),
    open_ms: 0,
    engaged_ms: 0,
    max_scroll_pct: 0,
    read_state: 'n/a',
    blocker_active: false,
    feed_mode: 'normal',
    ...p,
  };
}

export function item(p: Partial<ItemRecord> = {}): ItemRecord {
  return {
    ...base,
    type: 'item',
    id: 'I1',
    visit_id: 'V1',
    platform: 'hn',
    platform_item_id: '100',
    kind: 'link',
    first_seen_at: Date.UTC(2026, 11, 16, 10),
    dwell_ms: 0,
    max_visible_pct: 0,
    action: 'none',
    arrival: 'served',
    ...p,
  };
}

export function span(p: Partial<FocusSpanRecord> = {}): FocusSpanRecord {
  return { ...base, type: 'focus_span', id: 'S1', started_at: Date.UTC(2026, 11, 16, 10), ended_at: Date.UTC(2026, 11, 16, 10, 5), kind: 'focused', ...p };
}

/** A fetch fake that answers from a handler and records every call. */
export function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit; body?: any }[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, init, body });
    return handler(url, init);
  }) as typeof fetch;
  return { fetch: f, calls };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(status === 304 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
