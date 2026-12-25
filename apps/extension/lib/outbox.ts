// The content script's way out: records from the collector wait here for up to a second and go to the service
// worker in one message. A message that fails (the worker restarting, or the worker answering that it could not
// store the batch) is put back and sent again by itself, so a record such as a save doesn't wait for the page's next
// record to carry it along.
import type { CaptureRecord } from '@rot-report/core';

/** Batches wait this long while the page is visible. */
export const FLUSH_AFTER_MS = 1000;
/** After a failed send: tried again after 1 s, then 2 s, then 3 s. After that the next record (or leaving the page) sends. */
export const RETRY_AFTER_MS = [1000, 2000, 3000] as const;
/** Records kept while sends fail. */
export const MAX_QUEUED = 2000;

/** The worker's reasons for not recording at all (not paired, or its token was rejected). Sending again cannot help. */
const NOT_RECORDING = new Set(['unpaired', 'needs-repair']);

/** Why the worker did not take a batch, from its reply `{ ok: false, error }`; undefined when it took it. */
function notTaken(reply: unknown): string | undefined {
  const r = reply as { ok?: unknown; error?: unknown } | null | undefined;
  return r && typeof r === 'object' && r.ok === false ? String(r.error ?? 'not stored') : undefined;
}

export interface OutboxDeps {
  /** Sends one batch to the worker; resolves with the worker's reply (`{ ok: false, error }` when it did not store it). */
  send(records: CaptureRecord[]): Promise<unknown>;
  /** The extension was reloaded or removed: nothing can be delivered any more. */
  invalid(): boolean;
  /** The page is hidden or unloading: there may be no "later", so a batch goes right after the collector returns. */
  hidden(): boolean;
}

export interface Outbox {
  /** The collector's sink. */
  push(r: CaptureRecord): void;
  /** Sends what is queued now; resolves once the worker has it, rejects if the send failed (it is retried). */
  flush(): Promise<void>;
  /** `flush`, with a failure left to the retry. */
  flushQuietly(): void;
}

export function createOutbox(d: OutboxDeps): Outbox {
  let queue: CaptureRecord[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let microtask = false;
  /** Sends that have failed in a row. */
  let failed = 0;

  const flush = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!queue.length || d.invalid()) return Promise.resolve();
    const records = queue;
    queue = [];
    const again = (e: unknown): never => {
      if (!d.invalid()) {
        queue = records.concat(queue).slice(-MAX_QUEUED);
        const wait = RETRY_AFTER_MS[failed++];
        if (wait !== undefined) timer ??= setTimeout(flushQuietly, wait);
      }
      throw e;
    };
    return d.send(records).then((reply) => {
      const why = notTaken(reply);
      if (why === undefined) {
        failed = 0;
        return;
      }
      // An answer is not a delivery: the worker says it did not store the batch. If it is not recording at all the
      // batch is let go (kept, it would reach whichever server is paired next); anything else is tried again.
      if (NOT_RECORDING.has(why)) throw new Error(why);
      again(new Error(why));
    }, again);
  };
  const flushQuietly = () => void flush().catch(() => {});

  return {
    push(r) {
      queue.push(r);
      if (d.hidden()) {
        // The collector emits a visit, its items and spans synchronously in one go: send them together.
        if (!microtask) {
          microtask = true;
          queueMicrotask(() => {
            microtask = false;
            flushQuietly();
          });
        }
      } else timer ??= setTimeout(flushQuietly, FLUSH_AFTER_MS);
    },
    flush,
    flushQuietly,
  };
}
