// The content script's outbox: batches records for the worker and, when a send fails, sends again by itself.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutbox, MAX_QUEUED } from '../lib/outbox';
import { item } from './helpers';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(o: { hidden?: boolean } = {}) {
  const state = { invalid: false, hidden: !!o.hidden };
  const send = vi.fn(async (_records: unknown[]) => undefined as unknown);
  const outbox = createOutbox({ send, invalid: () => state.invalid, hidden: () => state.hidden });
  const sent = () => send.mock.calls.map((c) => (c[0] as { id: string }[]).map((r) => r.id));
  return { state, send, outbox, sent };
}
const rec = (id: string) => item({ id });

describe('outbox', () => {
  it('sends a visible page’s records together after a second', async () => {
    const { outbox, sent } = setup();
    outbox.push(rec('a'));
    await vi.advanceTimersByTimeAsync(600);
    outbox.push(rec('b'));
    expect(sent()).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(sent()).toEqual([['a', 'b']]);
  });

  it('a hidden page’s records go at once, in one message', async () => {
    const { outbox, sent } = setup({ hidden: true });
    outbox.push(rec('a'));
    outbox.push(rec('b'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([['a', 'b']]);
  });

  it('a failed send is tried again by itself, without waiting for the next record', async () => {
    const { outbox, send, sent } = setup();
    send.mockRejectedValueOnce(new Error('Could not establish connection'));
    outbox.push(rec('save'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent()).toEqual([['save'], ['save']]);
    // Delivered: nothing more is sent.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the order when records arrive while a send is failing, and tells the caller of flush that it failed', async () => {
    const { outbox, send, sent } = setup();
    send.mockRejectedValueOnce(new Error('worker restarting'));
    outbox.push(rec('a'));
    const flushed = outbox.flush();
    outbox.push(rec('b'));
    await expect(flushed).rejects.toThrow('worker restarting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent()).toEqual([['a'], ['a', 'b']]);
  });

  it('an answer that the worker did not store the batch is not a delivery: it is kept and sent again', async () => {
    const { outbox, send, sent } = setup();
    send.mockResolvedValueOnce({ ok: false, error: 'disk full' });
    outbox.push(rec('save'));
    const flushed = outbox.flush();
    await expect(flushed).rejects.toThrow('disk full');
    send.mockResolvedValueOnce({ ok: true, added: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent()).toEqual([['save'], ['save']]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(['unpaired', 'needs-repair'])('a worker that is not recording (%s) is not sent the batch again, and the caller of flush is told', async (error) => {
    const { outbox, send, sent } = setup();
    send.mockResolvedValue({ ok: false, error });
    outbox.push(rec('a'));
    await expect(outbox.flush()).rejects.toThrow(error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toEqual([['a']]);
    // Paired again later: what was refused does not come back with the next record.
    send.mockResolvedValue({ ok: true, added: 1 });
    outbox.push(rec('b'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent().at(-1)).toEqual(['b']);
  });

  it('tries three more times (after 1, 2 and 3 s), then waits for the next record, which starts over', async () => {
    const { outbox, send, sent } = setup();
    send.mockRejectedValue(new Error('no worker'));
    outbox.push(rec('a'));
    await vi.advanceTimersByTimeAsync(1000 + 1000 + 2000 + 3000);
    expect(send).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(4);
    send.mockResolvedValue(undefined);
    outbox.push(rec('b'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent().at(-1)).toEqual(['a', 'b']);
    // A later failure gets its retries again.
    send.mockRejectedValueOnce(new Error('no worker'));
    outbox.push(rec('c'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent().slice(-2)).toEqual([['c'], ['c']]);
  });

  it('stops once the extension is gone, and never keeps more than the cap', async () => {
    const { outbox, send, state } = setup();
    send.mockRejectedValue(new Error('no worker'));
    for (let i = 0; i < MAX_QUEUED + 50; i++) outbox.push(rec(`r${i}`));
    await vi.advanceTimersByTimeAsync(2000);
    expect((send.mock.calls.at(-1)![0] as unknown[]).length).toBe(MAX_QUEUED);
    const calls = send.mock.calls.length;
    state.invalid = true;
    outbox.push(rec('late'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(calls);
  });
});
