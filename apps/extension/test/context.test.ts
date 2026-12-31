// The content script's context: WXT's "invalidated" can be set off by the page, so it is believed only when the
// extension is really gone; a newer copy of the script is announced by the worker instead.
import { describe, expect, it, vi } from 'vitest';
import { guardContext, newScriptId } from '../lib/context';

/** WXT's context as the content script sees it: `invalidate()` is what its "script started" event does. */
function wxtContext() {
  const cbs: (() => void)[] = [];
  return { onInvalidated: (cb: () => void) => void cbs.push(cb), invalidate: () => cbs.forEach((cb) => cb()) };
}

function setup() {
  const wxt = wxtContext();
  const state = { alive: true };
  const ctx = guardContext(wxt, () => state.alive, newScriptId(1_000));
  const stopped = vi.fn();
  ctx.onInvalidated(stopped);
  return { wxt, state, ctx, stopped };
}

describe('content script context', () => {
  it('a page that sends WXT’s "script started" event does not stop the script: the extension is still there', () => {
    const { wxt, ctx, stopped } = setup();
    wxt.invalidate();
    wxt.invalidate();
    expect(ctx.isInvalid).toBe(false);
    expect(stopped).not.toHaveBeenCalled();
  });

  it('the extension reloaded or removed ends it, once', () => {
    const { wxt, state, ctx, stopped } = setup();
    state.alive = false;
    wxt.invalidate();
    expect(ctx.isInvalid).toBe(true);
    expect(stopped).toHaveBeenCalledTimes(1);
    wxt.invalidate();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('a lost extension is noticed without WXT’s event too (a page may have used it up)', () => {
    const { wxt, state, ctx, stopped } = setup();
    wxt.invalidate();
    state.alive = false;
    expect(stopped).not.toHaveBeenCalled();
    expect(ctx.isInvalid).toBe(true);
    expect(stopped).toHaveBeenCalledTimes(1);
    // Cleanup asked for after the end runs at once.
    const late = vi.fn();
    ctx.onInvalidated(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('steps aside for a newer copy the worker announces, never for itself or an older one', () => {
    const { ctx, stopped } = setup();
    ctx.superseded(ctx.id);
    ctx.superseded(newScriptId(999));
    ctx.superseded(undefined as never);
    expect(ctx.isInvalid).toBe(false);
    ctx.superseded(newScriptId(1_001));
    expect(ctx.isInvalid).toBe(true);
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('of two copies that start together exactly one stays, whichever announcement arrives first', () => {
    const a = guardContext(wxtContext(), () => true, newScriptId(5_000));
    const b = guardContext(wxtContext(), () => true, newScriptId(5_000));
    for (const id of [b.id, a.id]) {
      a.superseded(id);
      b.superseded(id);
    }
    expect([a.isInvalid, b.isInvalid].filter(Boolean)).toHaveLength(1);
  });

  it('a cleanup that throws in an orphaned page does not keep the others from running', () => {
    const { ctx, stopped } = setup();
    const after = vi.fn();
    ctx.onInvalidated(() => {
      throw new Error('runtime is gone');
    });
    ctx.onInvalidated(after);
    ctx.superseded(newScriptId(2_000));
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
  });
});
