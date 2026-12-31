import { describe, expect, it } from 'vitest';
import { RecordBuffer } from '../lib/buffer';
import { mergeItem, mergeKey, mergeRecord, mergeVisit } from '../lib/merge';
import { freshDb, item, span, visit } from './helpers';

describe('merge rules (records.md)', () => {
  it('visit: numeric max, ended_at max, read_state + text from latest heartbeat, first non-unknown arrival', () => {
    const a = visit({ engaged_ms: 5000, open_ms: 9000, max_scroll_pct: 40, last_heartbeat_at: 2000, read_state: 'partial', title: 'Old', arrival: 'unknown' });
    const b = visit({ engaged_ms: 3000, open_ms: 12000, max_scroll_pct: 30, last_heartbeat_at: 1000, read_state: 'skim', title: 'Stale', ended_at: 1500, arrival: 'chosen' });
    const m = mergeVisit(a, b);
    expect(m.engaged_ms).toBe(5000);
    expect(m.open_ms).toBe(12000);
    expect(m.max_scroll_pct).toBe(40);
    expect(m.last_heartbeat_at).toBe(2000);
    expect(m.read_state).toBe('partial'); // a has the later heartbeat
    expect(m.title).toBe('Old');
    expect(m.ended_at).toBe(1500);
    expect(m.arrival).toBe('chosen'); // first non-unknown
    const c = mergeVisit(m, visit({ last_heartbeat_at: 3000, arrival: 'served', title: '' }));
    expect(c.arrival).toBe('chosen');
    expect(c.title).toBe('Old'); // latest non-empty
  });

  it('item: dwell/visibility max, first_seen min, latest non-none action, seen never turns back to blocked', () => {
    const seen = item({ dwell_ms: 4000, max_visible_pct: 80, first_seen_at: 500, action: 'like', text: 'hello' });
    const blocked = item({ dwell_ms: 0, max_visible_pct: 0, first_seen_at: 300, blocked_by: 'f1', action: 'none', id: 'I2' });
    const m = mergeItem(seen, blocked);
    expect(m.blocked_by).toBeUndefined();
    expect(m.dwell_ms).toBe(4000);
    expect(m.first_seen_at).toBe(300);
    expect(m.action).toBe('like');
    expect(m.text).toBe('hello');
    expect(m.id).toBe('I1');
    const m2 = mergeItem(blocked, item({ dwell_ms: 1200, action: 'open' }));
    expect(m2.blocked_by).toBeUndefined();
    expect(m2.action).toBe('open');
    expect(mergeItem(blocked, blocked).blocked_by).toBe('f1');
  });

  it('focus_span: duplicates ignored; keys', () => {
    const a = span({ ended_at: 10 });
    expect(mergeRecord(a, span({ ended_at: 99 }))).toBe(a);
    expect(mergeKey(item())).toBe('item:V1|hn|100');
    expect(mergeKey(visit())).toBe('visit:V1');
  });
});

describe('RecordBuffer', () => {
  it('upserts by merge key and keeps one row per key', async () => {
    const buf = new RecordBuffer(freshDb());
    await buf.add([visit({ engaged_ms: 1000, last_heartbeat_at: 1 }), item({ dwell_ms: 100 })]);
    await buf.add([visit({ engaged_ms: 3000, last_heartbeat_at: 2 }), item({ dwell_ms: 50, id: 'other-id' })]);
    expect(await buf.count()).toBe(2);
    const all = await buf.all();
    const v = all.find((e) => e.rec.type === 'visit')!.rec;
    const i = all.find((e) => e.rec.type === 'item')!.rec;
    expect(v.type === 'visit' && v.engaged_ms).toBe(3000);
    expect(i.type === 'item' && [i.dwell_ms, i.id]).toEqual([100, 'I1']);
  });

  it('batches by count and bytes, oldest first', async () => {
    let t = 0;
    const buf = new RecordBuffer(freshDb(), () => ++t);
    await buf.add(Array.from({ length: 12 }, (_, k) => item({ platform_item_id: String(k), text: 'x'.repeat(1000) })));
    const b1 = await buf.takeBatch(5);
    expect(b1.records).toHaveLength(5);
    const b2 = await buf.takeBatch(500, 3500);
    expect(b2.records.length).toBe(2); // ~1.3 KB each
    expect(b2.bytes).toBeLessThanOrEqual(3500);
    const b3 = await buf.takeBatch(500, 10); // always at least one
    expect(b3.records).toHaveLength(1);
  });

  it('ack deletes only rows whose revision is unchanged (heartbeat mid-upload survives)', async () => {
    const buf = new RecordBuffer(freshDb());
    await buf.add([visit({ engaged_ms: 1 }), item()]);
    const batch = await buf.takeBatch();
    await buf.add([visit({ engaged_ms: 2, last_heartbeat_at: Date.now() })]); // lands during upload
    await buf.ack(batch.sent);
    const left = await buf.all();
    expect(left).toHaveLength(1);
    expect(left[0]!.rec.type === 'visit' && left[0]!.rec.engaged_ms).toBe(2);
  });

  it('drops tombstoned records on add and purges buffered ones', async () => {
    const buf = new RecordBuffer(freshDb());
    const at = Date.UTC(2026, 11, 17);
    const r = await buf.add([visit({ domain: 'news.example.com' }), visit({ id: 'V2', domain: 'other.org' })], [{ target_type: 'domain', target: 'example.com', at }]);
    expect(r).toEqual({ added: 1, dropped: 1, evicted: 0 });
    await buf.add([item({ visit_id: 'V2', author: 'priya_builds' }), item({ visit_id: 'V2', platform_item_id: '2', author: 'anjali_dev' }), span({ visit_id: 'V2' })]);
    expect(await buf.purge([{ target_type: 'account', target: 'hn:PRIYA_BUILDS', at }])).toBe(1);
    expect(await buf.count()).toBe(3);
    // domain tombstone reaches items and spans through their visit
    expect(await buf.purge([{ target_type: 'domain', target: 'other.org', at }])).toBe(3);
    expect(await buf.count()).toBe(0);
  });

  it('day, visit and all tombstones', async () => {
    const buf = new RecordBuffer(freshDb());
    await buf.add([
      visit({ id: 'A', started_at: Date.UTC(2026, 11, 15, 23, 30), tz: 'UTC' }),
      visit({ id: 'B', started_at: Date.UTC(2026, 11, 15, 23, 30), tz: 'Asia/Tokyo' }), // 16th in Tokyo
      visit({ id: 'C', started_at: Date.UTC(2026, 11, 16, 12) }),
    ]);
    const at = Date.UTC(2026, 11, 17);
    expect(await buf.purge([{ target_type: 'day', target: '2026-12-15', at }])).toBe(1);
    expect(await buf.purge([{ target_type: 'visit', target: 'C', at: 0 }])).toBe(1);
    // `all` covers only what happened before it
    await buf.add([visit({ id: 'D', started_at: at + 1000 })]);
    expect(await buf.purge([{ target_type: 'all', target: '', at }])).toBe(1);
    expect((await buf.all()).map((e) => (e.rec as { id: string }).id)).toEqual(['D']);
  });
});
