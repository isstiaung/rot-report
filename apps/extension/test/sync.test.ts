import { describe, expect, it } from 'vitest';
import { RecordBuffer } from '../lib/buffer';
import { backoffMs, syncOnce, type SyncDeps } from '../lib/sync';
import type { Config, SyncStatus } from '../lib/types';
import { fakeFetch, freshDb, item, json, visit } from './helpers';

const CONFIG: Config = { serverUrl: 'https://rr.example', token: 'idt_test', pairedAt: 0 };

function setup(handler: Parameters<typeof fakeFetch>[0], config: Config | null = CONFIG) {
  const buffer = new RecordBuffer(freshDb());
  let status: SyncStatus = { failures: 0, rejectedTotal: 0 };
  let now = 1_000_000;
  const ff = fakeFetch(handler);
  const deps: SyncDeps = {
    buffer,
    fetch: ff.fetch,
    getConfig: async () => config ?? undefined,
    getStatus: async () => status,
    setStatus: async (p) => {
      status = { ...status, ...p };
      for (const k of Object.keys(status) as (keyof SyncStatus)[]) if (status[k] === undefined) delete status[k];
    },
    now: () => now,
  };
  return { deps, buffer, calls: ff.calls, status: () => status, advance: (ms: number) => (now += ms) };
}

const many = (n: number) => Array.from({ length: n }, (_, k) => item({ platform_item_id: String(k), id: `I${k}` }));

describe('syncOnce', () => {
  it('uploads in ≤500-record batches with the bearer token and empties the buffer', async () => {
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length, rejected: [] }));
    await t.buffer.add([...many(620), visit()]);
    const out = await syncOnce(t.deps);
    expect(out).toMatchObject({ kind: 'ok', accepted: 621 });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[0]!.url).toBe('https://rr.example/ingest');
    expect((t.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer idt_test');
    expect(t.calls[0]!.body.records).toHaveLength(500);
    expect(await t.buffer.count()).toBe(0);
    expect(t.status().lastSyncAt).toBe(1_000_000);
  });

  it('drops per-record rejections instead of retrying them', async () => {
    const t = setup(() => json(200, { accepted: 1, rejected: [{ id: 'I1', reason: 'text_over_cap' }] }));
    await t.buffer.add(many(2));
    const out = await syncOnce(t.deps);
    expect(out).toMatchObject({ kind: 'ok', rejected: 1 });
    expect(await t.buffer.count()).toBe(0);
    expect(t.status().rejectedTotal).toBe(1);
    expect(t.status().lastRejected?.[0]?.reason).toBe('text_over_cap');
  });

  it.each([
    ['a sign-in page', () => new Response('<!doctype html><title>Sign in</title>', { status: 200, headers: { 'content-type': 'text/html' } })],
    ['an empty body', () => new Response('', { status: 200 })],
    ['JSON that is not the server’s', () => json(200, { ok: true })],
    ['a JSON list', () => json(200, [1, 2])],
    ['null', () => json(200, null)],
    ['a count that is not a number', () => json(200, { accepted: '2' })],
  ])('200 with %s is not an upload: the buffer is kept and it backs off', async (_name, reply) => {
    const t = setup(reply);
    await t.buffer.add(many(3));
    const out = await syncOnce(t.deps);
    expect(out).toMatchObject({ kind: 'error', retryInMs: 30_000 });
    if (out.kind === 'error') expect(out.error).toMatch(/not as Rot Report/);
    expect(await t.buffer.count()).toBe(3);
    expect(t.status()).toMatchObject({ failures: 1, nextAttemptAt: 1_000_000 + 30_000 });
    expect(t.status().lastSyncAt).toBeUndefined();
    expect(t.status().needsRepair).toBeUndefined();
  });

  it('200 from another origin after a redirect is not an upload, even with the right JSON; a redirect on the server itself is', async () => {
    const from = (url: string) => () => {
      const res = json(200, { accepted: 3, rejected: [] });
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    };
    const away = setup(from('https://login.example/ingest'));
    await away.buffer.add(many(3));
    expect(await syncOnce(away.deps)).toMatchObject({ kind: 'error' });
    expect(await away.buffer.count()).toBe(3);
    const same = setup(from('https://rr.example/v2/ingest'));
    await same.buffer.add(many(3));
    expect(await syncOnce(same.deps)).toMatchObject({ kind: 'ok', accepted: 3 });
    expect(await same.buffer.count()).toBe(0);
  });

  it('401: stops, keeps the buffer, flags re-pair, and does not retry', async () => {
    const t = setup(() => json(401, { error: 'unauthorized' }));
    await t.buffer.add(many(3));
    expect(await syncOnce(t.deps)).toEqual({ kind: 'unauthorized' });
    expect(t.status().needsRepair).toBe(true);
    expect(await t.buffer.count()).toBe(3);
    expect(await syncOnce(t.deps, { force: true })).toEqual({ kind: 'skipped', reason: 'needs-repair' });
    expect(t.calls).toHaveLength(1);
  });

  it('413: splits the batch until it fits; drops a single record that never fits', async () => {
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { platform_item_id: string }[];
      if (recs.some((r) => r.platform_item_id === '3')) return recs.length === 1 ? json(413, { error: 'too_large' }) : json(413, { error: 'too_large' });
      if (recs.length > 2) return json(413, { error: 'too_large' });
      return json(200, { accepted: recs.length, rejected: [] });
    });
    await t.buffer.add(many(8));
    const out = await syncOnce(t.deps);
    expect(out).toMatchObject({ kind: 'ok', accepted: 7, dropped413: 1 });
    expect(await t.buffer.count()).toBe(0);
  });

  it('5xx / 429 / network: keeps the buffer and backs off 30 s doubling to 30 min', async () => {
    let mode: 'fail' | 'net' | 'ok' = 'fail';
    const t = setup(() => {
      if (mode === 'net') throw new TypeError('Failed to fetch');
      return mode === 'fail' ? json(503, { error: 'unavailable' }) : json(200, { accepted: 2, rejected: [] });
    });
    await t.buffer.add(many(2));
    const o1 = await syncOnce(t.deps);
    expect(o1).toMatchObject({ kind: 'error', retryInMs: 30_000 });
    expect(t.status().lastError).toContain('503');
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'backoff' });
    t.advance(30_000);
    mode = 'net';
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'error', retryInMs: 60_000 });
    expect(t.status().lastError).toContain('Couldn’t reach the server');
    expect(await t.buffer.count()).toBe(2);
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(20)).toBe(30 * 60_000);
    mode = 'ok';
    expect(await syncOnce(t.deps, { force: true })).toMatchObject({ kind: 'ok', accepted: 2 });
    expect(t.status().failures).toBe(0);
    expect(t.status().nextAttemptAt).toBeUndefined();
    expect(t.status().lastError).toBeUndefined();
  });

  it('does nothing when unpaired or when the buffer is empty', async () => {
    const t = setup(() => json(200, {}), null);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'unpaired' });
    const t2 = setup(() => json(200, {}));
    expect(await syncOnce(t2.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    expect(t2.calls).toHaveLength(0);
  });
});
