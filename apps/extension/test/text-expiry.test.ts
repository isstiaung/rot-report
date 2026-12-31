// Text does not wait on this device for more than a day: a buffered record captured over 24 hours ago keeps its
// numbers and loses its text. The record itself still waits up to 30 days.
import { describe, expect, it, vi } from 'vitest';
import type { ItemRecord, VisitRecord } from '@rot-report/core';
import { expireText, MAX_BUFFER_AGE_MS, RecordBuffer, TEXT_MAX_AGE_MS, TEXT_SWEEP_EVERY_MS } from '../lib/buffer';
import { freshDb, item, span, visit } from './helpers';

const T = Date.UTC(2026, 11, 20, 9);
const HOUR = 3600_000;
const post = (p: Partial<ItemRecord> = {}) => item({ platform: 'x', platform_item_id: '1', author: 'sample_account', text: 'a post', text_truncated: true, dwell_ms: 4200, first_seen_at: T, ...p });
const page = (domain: string, p: Partial<VisitRecord> = {}) =>
  visit({ id: `V-${domain}`, domain, url: `https://${domain}/sample_account/status/1`, title: 'sample_account: "a post"', excerpt: 'a post', engaged_ms: 9000, started_at: T, last_heartbeat_at: T + 60_000, ...p });

describe('expireText', () => {
  it('24 hours is 24 hours', () => {
    expect(TEXT_MAX_AGE_MS).toBe(24 * HOUR);
  });

  it('leaves a record alone for its first 24 hours', () => {
    const i = post();
    const v = page('x.com');
    expect(expireText(i, T + 24 * HOUR)).toBe(i);
    expect(expireText(v, T + 24 * HOUR)).toBe(v);
  });

  it('the mark that the text was an image description goes with the text', () => {
    const { text, text_truncated, ...rest } = post();
    expect(expireText(post({ text_stand_in: true }), T + 24 * HOUR + 1)).toEqual(rest);
  });

  it('after that an item loses its text and nothing else', () => {
    const { text, text_truncated, ...rest } = post();
    expect(expireText(post(), T + 24 * HOUR + 1)).toEqual(rest);
    // An item of any site: Hacker News too.
    expect(expireText(item({ text: 'a headline', first_seen_at: T }), T + 25 * HOUR)).toEqual(item({ first_seen_at: T }));
  });

  it.each(['x.com', 'twitter.com', 'instagram.com', 'mobile.twitter.com', 'm.x.com', 'help.instagram.com'])('after that a visit to %s loses its title and excerpt and nothing else', (domain) => {
    const v = page(domain);
    expect(expireText(v, T + 25 * HOUR)).toEqual({ ...v, title: '', excerpt: '' });
  });

  it.each(['example.com', 'netflix.com', 'x.com.example.org', 'notinstagram.com'])('a visit to %s keeps its title and excerpt however old it is', (domain) => {
    const v = page(domain);
    expect(expireText(v, T + 29 * 24 * HOUR)).toBe(v);
  });

  it.each([
    ['https://x.com/sample_account/status/1', true],
    ['https://mobile.twitter.com/sample_account', true],
    ['https://WWW.Instagram.com/p/abc/', true],
    ['https://x.com./home', true],
    ['https://example.com/x.com/instagram.com', false],
    ['not an address', false],
  ])('a visit with no domain goes by the host of its address, as the server does: %s', (url, isPostSite) => {
    const v = page('', { url });
    const out = expireText(v, T + 25 * HOUR);
    if (isPostSite) expect(out).toEqual({ ...v, title: '', excerpt: '' });
    else expect(out).toBe(v);
  });

  it('goes by when the record was captured, not by its latest update', () => {
    const v = page('x.com', { last_heartbeat_at: T + 25 * HOUR });
    expect(expireText(v, T + 25 * HOUR)).toMatchObject({ title: '', excerpt: '', last_heartbeat_at: T + 25 * HOUR });
  });

  it('leaves a focus span alone', () => {
    const s = span({ started_at: T, ended_at: T + 1000 });
    expect(expireText(s, T + 25 * HOUR)).toBe(s);
  });
});

describe('the buffer after 24 hours', () => {
  // In the order the buffer hands them out (rows buffered together go by key).
  const records = () => [post(), page('example.com'), page('x.com')];

  it('hands out a young record whole', async () => {
    let now = T + 1000;
    const buf = new RecordBuffer(freshDb(), () => now);
    await buf.add(records());
    now = T + 23 * HOUR;
    expect((await buf.takeBatch()).records).toEqual(records());
  });

  it('hands out an old record without its text, even if nothing else has touched the buffer since (the browser was closed for days)', async () => {
    const db = freshDb();
    await new RecordBuffer(db, () => T + 1000).add(records());
    // A new start, three days later: the first thing that happens is an upload.
    const later = new RecordBuffer(db, () => T + 72 * HOUR);
    const batch = await later.takeBatch();
    const { text, text_truncated, ...postWithoutText } = post();
    const expected = [postWithoutText, page('example.com'), { ...page('x.com'), title: '', excerpt: '' }];
    expect(batch.records).toEqual(expected);
    // And it is gone from storage, not only from the upload.
    expect((await later.all()).map((e) => e.rec)).toEqual(expected);
    // The upload is still confirmed row by row.
    await later.ack(batch.sent);
    expect(await later.count()).toBe(0);
  });

  it('takes old text out of storage when it prunes, without an upload (the server is unreachable)', async () => {
    const db = freshDb();
    await new RecordBuffer(db, () => T + 1000).add(records());
    const later = new RecordBuffer(db, () => T + 72 * HOUR);
    expect(await later.enforceCaps()).toBe(0);
    const kept = (await later.all()).map((e) => e.rec);
    expect(kept).toHaveLength(3);
    expect(JSON.stringify(kept.filter((r) => r.type === 'item' || (r.type === 'visit' && r.domain === 'x.com')))).not.toContain('a post');
    expect(kept.find((r) => r.type === 'visit' && r.domain === 'example.com')).toEqual(page('example.com'));
  });

  // The pass reads every row, and a service worker lives for about half a minute: the time of the last pass is kept
  // in storage, so a worker that has just started does not read the whole buffer again.
  it('the pass over the whole buffer runs at most once in 5 minutes, also across restarts', async () => {
    const db = freshDb();
    // Captured 2 minutes short of a day ago. Adding them runs the pass (the first one), at T.
    const young = records().map((r) => ({ ...r, ...(r.type === 'item' ? { first_seen_at: T - 24 * HOUR + 120_000 } : { started_at: T - 24 * HOUR + 120_000 }) }));
    await new RecordBuffer(db, () => T).add(young);
    const stored = async () => (await new RecordBuffer(db).all()).map((e) => e.rec);
    expect(await stored()).toEqual(young);
    // A new worker 4 minutes later: the text is 2 minutes past its day, but the last pass was 4 minutes ago.
    const reads = vi.spyOn(IDBCursor.prototype, 'continue');
    await new RecordBuffer(db, () => T + TEXT_SWEEP_EVERY_MS - 60_000).enforceCaps();
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    expect(await stored()).toEqual(young);
    // Another new worker, 5 minutes after that pass: now it runs, and the text goes.
    const third = new RecordBuffer(db, () => T + TEXT_SWEEP_EVERY_MS);
    const pass = vi.spyOn(IDBCursor.prototype, 'continue');
    await third.enforceCaps();
    expect(pass).toHaveBeenCalledTimes(3); // one step per row
    pass.mockRestore();
    expect(JSON.stringify((await stored()).filter((r) => r.type === 'item' || (r.type === 'visit' && r.domain === 'x.com')))).not.toContain('a post');
    // And not again in the same worker a minute later, nor in the next one.
    const again = vi.spyOn(IDBCursor.prototype, 'continue');
    await third.enforceCaps();
    await new RecordBuffer(db, () => T + TEXT_SWEEP_EVERY_MS + 60_000).enforceCaps();
    expect(again).not.toHaveBeenCalled();
    again.mockRestore();
  });

  it('text that is past its day is never handed out for upload, even between two passes', async () => {
    const db = freshDb();
    const young = [post({ first_seen_at: T - 24 * HOUR + 120_000 })];
    await new RecordBuffer(db, () => T).add(young);
    const later = new RecordBuffer(db, () => T + 180_000);
    await later.enforceCaps(); // too soon for a pass
    expect((await later.all())[0]!.rec).toHaveProperty('text');
    expect((await later.takeBatch()).records[0]).not.toHaveProperty('text');
  });

  it('never stores text that is already old when the record arrives', async () => {
    const buf = new RecordBuffer(freshDb(), () => T + 30 * HOUR);
    // A tab left open since yesterday reports its post again, text included.
    await buf.add([post({ dwell_ms: 5000 })]);
    const [e] = await buf.all();
    expect(e!.rec).toMatchObject({ dwell_ms: 5000 });
    expect('text' in e!.rec).toBe(false);
  });

  it('an old row that is updated does not get its text back', async () => {
    let now = T + 1000;
    const buf = new RecordBuffer(freshDb(), () => now);
    await buf.add([page('x.com')]);
    now = T + 26 * HOUR;
    await buf.add([page('x.com', { engaged_ms: 20_000, last_heartbeat_at: now })]);
    expect((await buf.all())[0]!.rec).toMatchObject({ title: '', excerpt: '', engaged_ms: 20_000 });
  });

  it('the record itself still waits up to 30 days, then goes', async () => {
    let now = T + 1000;
    const buf = new RecordBuffer(freshDb(), () => now);
    await buf.add([post()]);
    now = T + MAX_BUFFER_AGE_MS - HOUR;
    expect(await buf.enforceCaps()).toBe(0);
    expect((await buf.takeBatch()).records).toHaveLength(1);
    now = T + MAX_BUFFER_AGE_MS + HOUR;
    expect(await buf.enforceCaps()).toBe(1);
    expect(await buf.count()).toBe(0);
  });
});

// Saves are no longer recorded. A row an older build of the extension buffered may still carry one.
describe('a buffered save from an older build', () => {
  it('is uploaded as an ordinary item: no save time, no Undo time, no link, and not `save` as the action', async () => {
    const buf = new RecordBuffer(freshDb(), () => T + 1000);
    await buf.add([post({ action: 'save', saved_at: T, url: 'https://x.com/sample_account/status/1' }), post({ platform_item_id: '2', id: 'I2', action: 'like', unsaved_at: T })]);
    const sent = (await buf.takeBatch()).records as ItemRecord[];
    expect(sent.map((r) => r.action)).toEqual(['none', 'like']);
    for (const r of sent) for (const f of ['saved_at', 'unsaved_at', 'url']) expect(f in r).toBe(false);
    expect(sent[0]).toMatchObject({ text: 'a post', dwell_ms: 4200 });
  });
});
