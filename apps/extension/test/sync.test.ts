import { describe, expect, it, vi } from 'vitest';
import { RecordBuffer, RESEND_AFTER_MS, RESEND_MAX_GAP_MS, RESEND_SOON_MS, resendGapMs, TEXT_MAX_AGE_MS } from '../lib/buffer';
import { backoffMs, syncOnce, type SyncDeps } from '../lib/sync';
import type { Config, SyncStatus } from '../lib/types';
import { fakeFetch, freshDb, item, json, span, visit } from './helpers';

const CONFIG: Config = { serverUrl: 'https://rr.example', token: 'idt_test', pairedAt: 0 };

function setup(handler: Parameters<typeof fakeFetch>[0], config: Config | null = CONFIG, start = 1_000_000) {
  let now = start;
  // The buffer reads the same clock as the upload.
  const buffer = new RecordBuffer(freshDb(), () => now);
  let status: SyncStatus = { failures: 0, rejectedTotal: 0 };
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

// The server could not sort a record's text (its AI was down or busy) and lists the record's id under `resend`.
describe('syncOnce: records the server asks for again', () => {
  const T = Date.UTC(2026, 11, 20, 9);
  const MIN = 60_000;
  /** Runs a sync every 30 seconds, as the alarm does, for `ms`; `each` sees the time since the start before each one. */
  const syncEvery30s = async (t: ReturnType<typeof setup>, ms: number, each?: (elapsed: number) => boolean | void) => {
    for (let elapsed = 0; elapsed <= ms; elapsed += 30_000, t.advance(30_000)) {
      if (each?.(elapsed) === false) return elapsed;
      await syncOnce(t.deps);
    }
    return ms;
  };
  /** Three posts seen a second before T, each with its text. */
  const posts = () => ['a', 'b', 'c'].map((k) => item({ id: `I-${k}`, platform: 'x', platform_item_id: k, author: 'sample_account', text: `post ${k}`, first_seen_at: T - 1000 }));
  const sentIds = (call: { body?: { records: { id: string }[] } }) => call.body!.records.map((r) => r.id);
  /** Answers every upload, listing under `resend` whichever of `ids` the batch holds. */
  const asking = (ids: () => string[]) => (_u: string, init: RequestInit) => {
    const recs = JSON.parse(String(init.body)).records as { id: string }[];
    return json(200, { accepted: recs.length, rejected: [], resend: recs.map((r) => r.id).filter((id) => ids().includes(id)) });
  };

  it('keeps a listed record and sends it again, text and all, once 5 minutes have passed; the others are let go as before', async () => {
    let want = ['I-b'];
    const t = setup(asking(() => want), CONFIG, T);
    await t.buffer.add(posts());
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 3 });
    expect((await t.buffer.all()).map((e) => e.rec.id)).toEqual(['I-b']);
    // It has been uploaded: it is not counted as waiting, and it does not make the next sync look for work.
    expect(await t.buffer.count()).toBe(0);
    t.advance(RESEND_AFTER_MS - 1000);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    expect(t.calls).toHaveLength(1);
    t.advance(1000);
    want = [];
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 1 });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.body.records).toEqual([posts()[1]]);
    // Answered without being listed again: done.
    expect(await t.buffer.all()).toEqual([]);
    t.advance(RESEND_AFTER_MS);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    expect(t.calls).toHaveLength(2);
  });

  it('a visit is kept and sent again the same way', async () => {
    let want = ['V1'];
    const t = setup(asking(() => want), CONFIG, T);
    const v = visit({ url: 'https://x.com/sample_account/status/1', domain: 'x.com', title: 'sample_account on X: "a post"', started_at: T - 5000, last_heartbeat_at: T });
    await t.buffer.add([v]);
    await syncOnce(t.deps);
    t.advance(RESEND_AFTER_MS);
    want = [];
    await syncOnce(t.deps);
    expect(t.calls.map((c) => c.body.records)).toEqual([[v], [v]]);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('does not send it again once the record is more than 24 hours old: the kept copy is dropped', async () => {
    const t = setup(asking(() => ['I-a', 'I-b', 'I-c']), CONFIG, T);
    await t.buffer.add(posts());
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toHaveLength(3);
    t.advance(TEXT_MAX_AGE_MS);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    expect(t.calls).toHaveLength(1);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a record first uploaded when it is already more than 24 hours old is not kept at all', async () => {
    const t = setup(asking(() => ['I-a']), CONFIG, T + TEXT_MAX_AGE_MS);
    await t.buffer.add(posts());
    await syncOnce(t.deps);
    expect(t.calls[0]!.body.records.some((r: { text?: string }) => 'text' in r)).toBe(false);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('the gap is 5 minutes, then doubles each time, up to 4 hours', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 30].map((n) => resendGapMs(n) / MIN)).toEqual([5, 10, 20, 40, 80, 160, 240, 240, 240]);
    expect(RESEND_MAX_GAP_MS).toBe(240 * MIN);
  });

  it('a record that is listed every time is sent again after 5, 10, 20, 40, 80, 160 minutes, then every 4 hours, and never once it is 24 hours old', async () => {
    const t = setup(asking(() => ['I-a']), CONFIG, T);
    await t.buffer.add(posts().slice(0, 1));
    const sentAt: number[] = [];
    let seen = 0;
    await syncEvery30s(t, 30 * 3600_000, (elapsed) => {
      // What the sync before this one sent.
      if (t.calls.length > seen) sentAt.push((elapsed - 30_000) / MIN);
      seen = t.calls.length;
    });
    // Gaps of 5, 10, 20, 40, 80, 160, 240, 240, 240, 240 minutes. The next would be 25 h 15 min after the post was seen.
    expect(sentAt).toEqual([0, 5, 15, 35, 75, 155, 315, 555, 795, 1035, 1275]);
    for (const c of t.calls) expect(c.body.records).toEqual(posts().slice(0, 1));
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a sorter that is down for 3 hours: the post is still here, and is sorted at the first try after it is back', async () => {
    let down = true;
    const sorted: unknown[] = [];
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string }[];
      if (!down) sorted.push(...recs);
      return json(200, { accepted: recs.length, rejected: [], resend: down ? recs.map((r) => r.id) : [] });
    }, CONFIG, T);
    await t.buffer.add(posts().slice(0, 1));
    const sentAt: number[] = [];
    let seen = 0;
    await syncEvery30s(t, 8 * 3600_000, (elapsed) => {
      if (t.calls.length > seen) sentAt.push((elapsed - 30_000) / MIN);
      seen = t.calls.length;
      if (elapsed >= 3 * 3600_000) down = false;
    });
    expect(sentAt).toEqual([0, 5, 15, 35, 75, 155, 315]);
    expect(sorted).toEqual(posts().slice(0, 1));
    expect(await t.buffer.all()).toEqual([]);
  });

  // The server sorts a limited number of posts per upload. The rest it did not try: it lists them under `resend_soon`,
  // which asks for them at the next sync and starts no gap.
  it('a backlog of 2,000 posts against a server that sorts 120 per upload: cleared in minutes, nothing dropped, no gap started', async () => {
    const PER_UPLOAD = 120;
    const sortedFrom = new Map<string, string>();
    const withoutText: string[] = [];
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string; text?: string }[];
      const resend_soon: string[] = [];
      let room = PER_UPLOAD;
      for (const r of recs) {
        if (sortedFrom.has(r.id)) continue;
        if (r.text === undefined) withoutText.push(r.id);
        else if (room-- > 0) sortedFrom.set(r.id, r.text);
        else resend_soon.push(r.id);
      }
      return json(200, { accepted: recs.length, rejected: [], resend_soon });
    }, CONFIG, T);
    const backlog = Array.from({ length: 2000 }, (_, k) => item({ id: `I${k}`, platform: 'x', platform_item_id: String(k), author: 'sample_account', text: `post ${k}`, first_seen_at: T - 1000 }));
    await t.buffer.add(backlog);
    // The first sync: four uploads of 500, 120 sorted from each. The other 1,520 are kept, with no gap and no count.
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(4);
    expect(sortedFrom.size).toBe(480);
    const kept = await t.buffer.all();
    expect(kept).toHaveLength(1520);
    expect(kept.every((e) => e.resend === undefined && 'text' in e.rec)).toBe(true);
    t.advance(30_000);
    let syncs = 1;
    const took = await syncEvery30s(t, 3600_000, () => {
      if (sortedFrom.size === backlog.length) return false;
      syncs++;
    });
    expect(sortedFrom.size).toBe(2000);
    expect(backlog.every((r) => sortedFrom.get(r.id) === r.text)).toBe(true);
    expect(withoutText).toEqual([]);
    expect(await t.buffer.all()).toEqual([]);
    // 480, 380, 360, 240, 160, 120, 120, 120 and the last 20: nine syncs half a minute apart, 19 uploads in all
    // (17 would be the least: 2,000 / 120), where the doubling gaps of `resend` took 13 hours.
    expect(syncs).toBe(9);
    expect(t.calls).toHaveLength(19);
    expect(took).toBeLessThanOrEqual(5 * MIN);
  }, 30_000); // about 2 s on a laptop; a slower machine running other tests alongside has gone past the usual 5 s

  it('`resend_soon`: the record is kept with its text and goes again at the next sync, not within the same one', async () => {
    let soon = ['I-b'];
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string }[];
      return json(200, { accepted: recs.length, resend_soon: recs.map((r) => r.id).filter((id) => soon.includes(id)) });
    }, CONFIG, T);
    await t.buffer.add(posts());
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 3 });
    // One upload, although the kept record is still here: it waits for the next sync.
    expect(t.calls).toHaveLength(1);
    const [row] = await t.buffer.all();
    expect(row).toMatchObject({ rec: posts()[1], at: [T + RESEND_SOON_MS, T] });
    expect(row!.resend).toBeUndefined();
    t.advance(30_000);
    soon = [];
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 1 });
    expect(t.calls[1]!.body.records).toEqual([posts()[1]]);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('`resend_soon` does not start, move or double a gap that `resend` set earlier', async () => {
    let answer: { resend?: string[]; resend_soon?: string[] } = { resend: ['I-a'] };
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length, ...answer }), CONFIG, T);
    await t.buffer.add(posts().slice(0, 1));
    await syncOnce(t.deps);
    const gap = { listed: 1, notBefore: T + RESEND_AFTER_MS };
    expect((await t.buffer.all())[0]!.resend).toEqual(gap);
    // Its time comes; this time the server has no room for it.
    t.advance(RESEND_AFTER_MS);
    answer = { resend_soon: ['I-a'] };
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(2);
    expect((await t.buffer.all())[0]).toMatchObject({ resend: gap, at: [T + RESEND_AFTER_MS + RESEND_SOON_MS, T] });
    // So it goes again at the next sync, and again at the one after: no 10 minutes of waiting, and no count.
    t.advance(30_000);
    await syncOnce(t.deps);
    t.advance(30_000);
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(4);
    expect((await t.buffer.all())[0]!.resend).toEqual(gap);
    // Tried and failed again: only now is it the second listing, with the 10-minute gap.
    t.advance(30_000);
    answer = { resend: ['I-a'] };
    await syncOnce(t.deps);
    const now = T + RESEND_AFTER_MS + 90_000;
    expect((await t.buffer.all())[0]).toMatchObject({ resend: { listed: 2, notBefore: now + 2 * RESEND_AFTER_MS }, at: [now + 2 * RESEND_AFTER_MS, T] });
    for (const c of t.calls) expect(c.body.records).toEqual(posts().slice(0, 1));
  });

  it('`resend_soon` for a record whose gap has not run out: it goes at the next sync anyway, and the gap stays', async () => {
    let answer: { resend?: string[]; resend_soon?: string[] } = { resend: ['I-a'] };
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length, ...answer }), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    await syncOnce(t.deps);
    // It changes, so it uploads half a minute later, well before its 5 minutes are over.
    t.advance(30_000);
    await t.buffer.add([{ ...a!, dwell_ms: 9000 }]);
    answer = { resend_soon: ['I-a'] };
    await syncOnce(t.deps);
    expect((await t.buffer.all())[0]!.resend).toEqual({ listed: 1, notBefore: T + RESEND_AFTER_MS });
    t.advance(30_000);
    answer = {};
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(3);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('`resend_soon` for a record more than 24 hours old: not kept, and its text is not sent again', async () => {
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string }[];
      return json(200, { accepted: recs.length, resend_soon: recs.map((r) => r.id) });
    }, CONFIG, T);
    await t.buffer.add(posts());
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toHaveLength(3);
    // Kept, and due at the next sync; but that sync comes a day later.
    t.advance(TEXT_MAX_AGE_MS);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    expect(t.calls).toHaveLength(1);
    expect(await t.buffer.all()).toEqual([]);
    // And one first uploaded when it is already that old goes without its text and is let go.
    await t.buffer.add(posts().slice(0, 1));
    await syncOnce(t.deps);
    expect(t.calls[1]!.body.records[0]).not.toHaveProperty('text');
    expect(await t.buffer.all()).toEqual([]);
  });

  it('an id in both lists is treated as `resend`', async () => {
    const t = setup(() => json(200, { accepted: 1, resend: ['I-a'], resend_soon: ['I-a'] }), CONFIG, T);
    await t.buffer.add(posts().slice(0, 1));
    await syncOnce(t.deps);
    expect((await t.buffer.all())[0]).toMatchObject({ resend: { listed: 1, notBefore: T + RESEND_AFTER_MS }, at: [T + RESEND_AFTER_MS, T] });
  });

  it.each([
    ['not a list', 'I-a'],
    ['a list of other things', [1, null, { id: 'I-a' }]],
    ['ids that were not in the upload', ['I-z']],
    ['the id of a focus span', ['S1']],
  ])('ignores a `resend_soon` that is %s', async (_name, resend_soon) => {
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length, resend_soon }), CONFIG, T);
    await t.buffer.add([...posts(), span({ id: 'S1', started_at: T - 5000, ended_at: T - 1000 })]);
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 4 });
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a visit listed in `resend_soon` is kept the same way', async () => {
    let soon = ['V1'];
    const t = setup(() => json(200, { accepted: 1, resend_soon: soon }), CONFIG, T);
    const v = visit({ url: 'https://x.com/home', domain: 'x.com', title: 'Home / X', started_at: T - 5000, last_heartbeat_at: T });
    await t.buffer.add([v]);
    await syncOnce(t.deps);
    t.advance(30_000);
    soon = [];
    await syncOnce(t.deps);
    expect(t.calls.map((c) => c.body.records)).toEqual([[v], [v]]);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('rows kept for sending again are not counted as waiting, however many there are', async () => {
    const t = setup((_u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string }[];
      return json(200, { accepted: recs.length, resend: recs.map((r) => r.id) });
    }, CONFIG, T);
    await t.buffer.add(Array.from({ length: 2100 }, (_, k) => item({ id: `I${k}`, platform_item_id: String(k), text: `post ${k}`, first_seen_at: T - 1000 })));
    expect(await t.buffer.count()).toBe(2100);
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toHaveLength(2100);
    expect(await t.buffer.count()).toBe(0);
    await t.buffer.add([visit({ started_at: T - 1000 }), item({ id: 'I-new', platform_item_id: 'new', first_seen_at: T }), { ...item({ id: 'I7', platform_item_id: '7', text: 'post 7', first_seen_at: T - 1000 }), dwell_ms: 5000 }]);
    // Two new rows, and one of the kept ones has something new to upload.
    expect(await t.buffer.count()).toBe(3);
    // A batch reads the waiting rows only: none of the 2,099 that are not due.
    const steps = vi.spyOn(IDBCursor.prototype, 'continue');
    expect((await t.buffer.takeBatch()).records.map((r) => r.id).sort()).toEqual(['I-new', 'I7', 'V1']);
    expect(steps.mock.calls.length).toBeLessThanOrEqual(3);
    steps.mockRestore();
  });

  it('an older server never lists anything: every record is let go after the upload', async () => {
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length }), CONFIG, T);
    await t.buffer.add(posts());
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 3 });
    expect(await t.buffer.all()).toEqual([]);
  });

  it.each([
    ['not a list', 'I-a'],
    ['a list of other things', [1, null, { id: 'I-a' }]],
    ['ids that were not in the upload', ['I-z']],
  ])('ignores a `resend` that is %s', async (_name, resend) => {
    const t = setup((_u, init) => json(200, { accepted: JSON.parse(String(init.body)).records.length, resend }), CONFIG, T);
    await t.buffer.add(posts());
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 3 });
    expect(await t.buffer.all()).toEqual([]);
  });

  it('413: the batch is still split, and a listed record of either half is kept', async () => {
    const t = setup((u, init) => {
      const recs = JSON.parse(String(init.body)).records as { id: string }[];
      return recs.length > 2 ? json(413, { error: 'too_large' }) : asking(() => ['I3', 'I6'])(u, init);
    }, CONFIG, T);
    await t.buffer.add(many(8).map((r) => ({ ...r, first_seen_at: T - 1000 })));
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 8, dropped413: 0 });
    expect((await t.buffer.all()).map((e) => e.rec.id).sort()).toEqual(['I3', 'I6']);
    t.advance(RESEND_AFTER_MS);
    await syncOnce(t.deps);
    expect(sentIds(t.calls.at(-1)!).sort()).toEqual(['I3', 'I6']);
  });

  it('413: a single record that never fits is dropped, listed or not', async () => {
    const t = setup(() => json(413, { error: 'too_large', resend: ['I-a'] }), CONFIG, T);
    await t.buffer.add(posts().slice(0, 1));
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', dropped413: 1 });
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a kept record that changes uploads at the next sync as usual, and that upload does not move its next try', async () => {
    let want = ['I-a'];
    const t = setup(asking(() => want), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    await syncOnce(t.deps);
    // The post is still on screen: half a minute later the page reports more time on it.
    t.advance(30_000);
    await t.buffer.add([{ ...a!, dwell_ms: 9000 }]);
    expect(await t.buffer.count()).toBe(1);
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.body.records[0]).toMatchObject({ id: 'I-a', dwell_ms: 9000, text: 'post a' });
    // Listed again, 30 seconds after the first try: the gap has not doubled, and it is still due 5 minutes after the first.
    expect((await t.buffer.all())[0]!.resend).toEqual({ listed: 1, notBefore: T + RESEND_AFTER_MS });
    expect(await t.buffer.count()).toBe(0);
    t.advance(RESEND_AFTER_MS - 60_000);
    expect(await syncOnce(t.deps)).toEqual({ kind: 'skipped', reason: 'empty' });
    t.advance(30_000);
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(3);
    // Listed once its time had come: now the gap doubles.
    expect((await t.buffer.all())[0]!.resend).toEqual({ listed: 2, notBefore: T + RESEND_AFTER_MS + 2 * RESEND_AFTER_MS });
    t.advance(2 * RESEND_AFTER_MS);
    want = [];
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(4);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a record that changes while its upload is in the air, and is then listed: the new data uploads next, and it is kept after that', async () => {
    const t = setup(asking(() => ['I-a']), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    const batch = await t.buffer.takeBatch();
    // The upload is on its way; the page reports more time on the post.
    await t.buffer.add([{ ...a!, dwell_ms: 9000 }]);
    await t.buffer.ack(batch.sent, ['I-a']);
    // The row is still waiting (what the server has is older), and remembers it was asked for.
    expect(await t.buffer.count()).toBe(1);
    expect((await t.buffer.all())[0]).toMatchObject({ rec: { dwell_ms: 9000, text: 'post a' }, resend: { listed: 1, notBefore: T + RESEND_AFTER_MS } });
    t.advance(30_000);
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body.records[0]).toMatchObject({ id: 'I-a', dwell_ms: 9000, text: 'post a' });
    // Listed again: now the server has the row as it is, and it waits for the time it already had.
    expect(await t.buffer.count()).toBe(0);
    expect((await t.buffer.all())[0]!.resend).toEqual({ listed: 1, notBefore: T + RESEND_AFTER_MS });
    t.advance(RESEND_AFTER_MS - 30_000);
    await syncOnce(t.deps);
    expect(t.calls).toHaveLength(2);
  });

  it('a kept record that changes after it is 24 hours old: the new numbers upload without the text, and it is not kept again', async () => {
    const t = setup(asking(() => ['I-a']), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toHaveLength(1);
    // A tab left open: a day later the page reports the post again, text included.
    t.advance(TEXT_MAX_AGE_MS);
    await t.buffer.add([{ ...a!, dwell_ms: 60_000 }]);
    expect(await syncOnce(t.deps)).toMatchObject({ kind: 'ok', accepted: 1 });
    expect(t.calls).toHaveLength(2);
    const { text, ...withoutText } = a!;
    expect(t.calls[1]!.body.records).toEqual([{ ...withoutText, dwell_ms: 60_000 }]);
    // The server lists it once more; there is no text left to send, so the row is let go.
    expect(await t.buffer.all()).toEqual([]);
    await syncEvery30s(t, RESEND_MAX_GAP_MS);
    expect(t.calls).toHaveLength(2);
  });

  it('the same, when the change arrives while the upload that gives up is in the air: the row stays for its new numbers only', async () => {
    const t = setup(asking(() => ['I-a']), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    await syncOnce(t.deps);
    t.advance(TEXT_MAX_AGE_MS);
    await t.buffer.add([{ ...a!, dwell_ms: 60_000 }]);
    const batch = await t.buffer.takeBatch();
    await t.buffer.add([{ ...a!, dwell_ms: 90_000 }]);
    await t.buffer.ack(batch.sent, ['I-a']);
    const [row] = await t.buffer.all();
    expect(row!.rec).toMatchObject({ dwell_ms: 90_000 });
    expect(row!.rec).not.toHaveProperty('text');
    expect(row!.resend).toBeUndefined();
    expect(await t.buffer.count()).toBe(1);
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('a kept record that changes while the server no longer asks for it is simply uploaded and let go', async () => {
    let want = ['I-a'];
    const t = setup(asking(() => want), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    await syncOnce(t.deps);
    t.advance(30_000);
    await t.buffer.add([{ ...a!, dwell_ms: 9000 }]);
    want = [];
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toEqual([]);
  });

  it('forgetting a site also removes a record kept for sending again', async () => {
    const t = setup(asking(() => ['V1']), CONFIG, T);
    await t.buffer.add([visit({ domain: 'x.com', url: 'https://x.com/home', started_at: T - 5000, last_heartbeat_at: T })]);
    await syncOnce(t.deps);
    expect(await t.buffer.all()).toHaveLength(1);
    expect(await t.buffer.purge([{ target_type: 'domain', target: 'x.com', at: T + 1 }])).toBe(1);
    expect(await t.buffer.all()).toEqual([]);
  });

  // Revisions never repeat for a key, so an answer to an upload of a row that has since been deleted and made again
  // cannot be taken for the new row.
  it('a row that is forgotten and seen again while its upload is in the air survives the answer to that upload', async () => {
    const t = setup(asking(() => []), CONFIG, T);
    const [a] = posts();
    await t.buffer.add([a!]);
    const batch = await t.buffer.takeBatch();
    expect(await t.buffer.purge([{ target_type: 'account', target: 'x:sample_account', at: T }])).toBe(1);
    t.advance(1000);
    const again = { ...a!, id: 'I-again', first_seen_at: T + 1000, dwell_ms: 700 };
    await t.buffer.add([again]);
    await t.buffer.ack(batch.sent);
    expect((await t.buffer.all()).map((e) => e.rec)).toEqual([again]);
    // Also when the buffer was emptied in between, and when the answer asks for the old row again.
    const second = await t.buffer.takeBatch();
    await t.buffer.clear();
    await t.buffer.add([again]);
    await t.buffer.ack(second.sent, ['I-again']);
    const [row] = await t.buffer.all();
    expect(row).toMatchObject({ rec: again, resend: { listed: 1 } });
    expect(await t.buffer.count()).toBe(1);
    expect(row!.rev).not.toBe(second.sent[0]!.rev);
  });
});
