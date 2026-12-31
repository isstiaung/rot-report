import { describe, expect, it } from 'vitest';
import { RecordBuffer } from '../lib/buffer';
import { freshDb, span } from './helpers';

const spans = (from: number, n: number) => Array.from({ length: n }, (_, i) => span({ id: `S${from + i}`, started_at: from + i, ended_at: from + i + 1000 }));

describe('buffer caps', () => {
  it('drops the oldest records beyond the count limit and reports how many', async () => {
    let now = 1_000;
    const buf = new RecordBuffer(freshDb(), () => now, 10, 30 * 86400_000);
    expect((await buf.add(spans(0, 8))).evicted).toBe(0);
    now = 2_000;
    const r = await buf.add(spans(100, 5));
    expect(r).toMatchObject({ added: 5, evicted: 3 });
    expect(await buf.count()).toBe(10);
    const ids = (await buf.all()).map((e) => (e.rec as { id: string }).id);
    // the 8 older entries share at=1000: 3 of them went, and every record of the newer batch stayed
    for (let i = 100; i < 105; i++) expect(ids).toContain(`S${i}`);
  });

  it('drops records first buffered more than the age limit ago', async () => {
    let now = 0;
    const day = 86400_000;
    const buf = new RecordBuffer(freshDb(), () => now, 50_000, 30 * day);
    await buf.add(spans(0, 3));
    now = 10 * day;
    await buf.add(spans(10, 2));
    now = 31 * day; // the first three are now older than 30 days; the next two are 21 days old
    const r = await buf.add(spans(20, 1));
    expect(r.evicted).toBe(3);
    expect(await buf.count()).toBe(3);
    expect((await buf.all()).map((e) => (e.rec as { id: string }).id).sort()).toEqual(['S10', 'S11', 'S20']);
  });

  it('a record still being updated keeps its first-buffered time (age is from first buffering)', async () => {
    let now = 0;
    const day = 86400_000;
    const buf = new RecordBuffer(freshDb(), () => now, 50_000, 30 * day);
    await buf.add([span({ id: 'A' })]);
    now = 29 * day;
    await buf.add([span({ id: 'A' })]); // duplicate merge; `at` stays 0
    now = 31 * day;
    expect((await buf.add([span({ id: 'B' })])).evicted).toBe(1);
  });
});
