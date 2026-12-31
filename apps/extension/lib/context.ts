// When a content script may be told it is finished.
// WXT ends a content script when it hears its "script started" event on the document, which is how a fresh copy stops
// the one before it. That event travels through the page, so the page can send it too, and any site could switch off
// its own measurement that way. Here the event is believed only when the extension really is gone for this page (it
// was reloaded, updated or removed: its APIs lose their id). A second copy started while the extension is still there
// is announced by the worker instead, over extension messaging, which a page cannot reach.

/** What the content script asks of its context: the two members of WXT's that it used, and the worker's announcement. */
export interface ScriptContext {
  /** This copy's own id: the time it started, then a random part, so a later copy's id sorts after it. */
  readonly id: string;
  /** True once this copy must do nothing more. */
  readonly isInvalid: boolean;
  /** `cb` runs once, when this copy is finished. */
  onInvalidated(cb: () => void): void;
  /** The worker says the copy `id` started in this frame: this copy steps aside if that one is newer. */
  superseded(id: string): void;
}

export const newScriptId = (now = Date.now()): string => `${now.toString(36).padStart(10, '0')}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * `wxt` is WXT's context, `extensionAlive` whether the extension's APIs still answer to this page. The page can make
 * WXT's context invalid at any time, so nothing here reads `wxt.isInvalid`: the extension is asked each time instead.
 */
export function guardContext(wxt: { onInvalidated(cb: () => void): unknown }, extensionAlive: () => boolean, id = newScriptId()): ScriptContext {
  let over = false;
  const cbs: (() => void)[] = [];
  const end = () => {
    if (over) return;
    over = true;
    for (const cb of cbs.splice(0)) {
      try {
        cb();
      } catch {
        /* cleanup in a page that has lost its extension: nothing to do */
      }
    }
  };
  wxt.onInvalidated(() => {
    if (!extensionAlive()) end();
  });
  return {
    id,
    get isInvalid() {
      if (!over && !extensionAlive()) end();
      return over;
    },
    onInvalidated(cb) {
      if (over) cb();
      else cbs.push(cb);
    },
    superseded(other) {
      if (typeof other === 'string' && other > id) end();
    },
  };
}
