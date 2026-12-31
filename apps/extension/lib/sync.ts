// Upload: POST /ingest in batches (spec/api.md "Ingest").
//   200 with the server's JSON → drop what was sent (accepted and per-record rejected alike: rejected ones would fail forever),
//     except records the answer lists under `resend`: the server could not sort their text and would like them again.
//     Those are kept and sent again later, after a gap that doubles from 5 minutes to 4 hours, for as long as the
//     record is less than a day old. Records it lists under `resend_soon` (it had no room for them in this upload)
//     are kept too, and go again at the next sync. The rules are in buffer.ts `ack`. An older server lists neither.
//   200 with anything else, or from another origin after a redirect → not the server: keep the buffer, back off
//   401 → stop and ask the user to pair again
//   413 → split the batch; a single record that is still too large is dropped
//   429 / 5xx / network → keep the buffer, back off 30 s doubling to 30 min
import type { CaptureRecord } from '@rot-report/core';
import type { RecordBuffer } from './buffer';
import { apiUrl, authHeaders, errorFrom, HttpError, NOT_THE_API, plainNetworkError, redirectedAway, type Fetch } from './http';
import type { Config, SyncStatus } from './types';

export const BACKOFF_BASE_MS = 30_000;
export const BACKOFF_MAX_MS = 30 * 60_000;
/** Batches per sync run, so one run can't hold the service worker forever. */
const MAX_BATCHES_PER_RUN = 20;

export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (failures - 1));
}

export interface SyncDeps {
  buffer: RecordBuffer;
  fetch: Fetch;
  getConfig: () => Promise<Config | undefined>;
  getStatus: () => Promise<SyncStatus>;
  setStatus: (patch: Partial<SyncStatus>) => Promise<void>;
  now: () => number;
}

export type SyncOutcome =
  | { kind: 'skipped'; reason: 'unpaired' | 'needs-repair' | 'backoff' | 'empty' }
  | { kind: 'ok'; accepted: number; rejected: number; dropped413: number; remaining: boolean }
  | { kind: 'unauthorized' }
  | { kind: 'error'; error: string; retryInMs: number };

class Unauthorized extends Error {}

interface IngestResponse {
  accepted: number;
  rejected?: { id: string; reason: string }[];
  /** Ids of records the server would like sent again (feed items; a visit's id is treated the same if one is listed). */
  resend?: string[];
  /** Ids of records the server did not get to in this upload, only because it held more than it sorts in one go. */
  resend_soon?: string[];
}

/** A list of ids from the server's answer: anything that is not a list of strings counts as none. */
const idList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : []);

/** The server's answer to POST /ingest (spec/api.md): a JSON object with a numeric `accepted`. */
async function ingestReply(res: Response): Promise<IngestResponse | null> {
  try {
    const body = (await res.json()) as IngestResponse | null;
    return body && typeof body === 'object' && typeof body.accepted === 'number' ? body : null;
  } catch {
    return null;
  }
}

export async function syncOnce(d: SyncDeps, opts: { force?: boolean } = {}): Promise<SyncOutcome> {
  const config = await d.getConfig();
  if (!config?.token) return { kind: 'skipped', reason: 'unpaired' };
  const status = await d.getStatus();
  if (status.needsRepair) return { kind: 'skipped', reason: 'needs-repair' };
  const now = d.now();
  if (!opts.force && status.nextAttemptAt && status.nextAttemptAt > now) return { kind: 'skipped', reason: 'backoff' };

  let accepted = 0;
  let dropped413 = 0;
  const rejected: { id: string; reason: string }[] = [];

  async function send(records: CaptureRecord[], sent: { key: string; rev: number }[]): Promise<void> {
    const res = await d.fetch(apiUrl(config!, '/ingest'), {
      method: 'POST',
      headers: authHeaders(config!, { 'content-type': 'application/json' }),
      body: JSON.stringify({ records, sent_at: d.now() }), // device clock, so the server can correct skew > 2 min
    });
    if (res.status === 401) throw new Unauthorized();
    if (res.status === 413) {
      if (records.length <= 1) {
        dropped413 += records.length;
        await d.buffer.ack(sent);
        return;
      }
      const mid = Math.ceil(records.length / 2);
      await send(records.slice(0, mid), sent.slice(0, mid));
      await send(records.slice(mid), sent.slice(mid));
      return;
    }
    if (!res.ok) throw await errorFrom(res);
    // A 200 is not proof the server took the batch: a sign-in page after a redirect, a parked domain and a proxy's
    // block page all answer 200. Only the server's own JSON is; anything else keeps the records for the next try.
    const body = redirectedAway(res, config!) ? null : await ingestReply(res);
    if (!body) throw new HttpError(res.status, undefined, NOT_THE_API);
    accepted += body.accepted;
    if (Array.isArray(body.rejected)) rejected.push(...body.rejected);
    await d.buffer.ack(sent, idList(body.resend), idList(body.resend_soon));
  }

  await d.setStatus({ lastAttemptAt: now });
  let remaining = false;
  try {
    let batches = 0;
    for (;;) {
      const batch = await d.buffer.takeBatch();
      if (!batch.records.length) break;
      if (batches++ >= MAX_BATCHES_PER_RUN) {
        remaining = true;
        break;
      }
      await send(batch.records, batch.sent);
    }
    if (batches === 0) {
      await d.setStatus({ failures: 0, nextAttemptAt: undefined, lastSyncAt: d.now() });
      return { kind: 'skipped', reason: 'empty' };
    }
  } catch (e) {
    if (e instanceof Unauthorized) {
      await d.setStatus({
        needsRepair: true,
        lastError: 'The server rejected this device’s token (401). Recording is paused until you pair this device again.',
        lastErrorAt: d.now(),
      });
      return { kind: 'unauthorized' };
    }
    const failures = (status.failures ?? 0) + 1;
    const wait = backoffMs(failures);
    const msg = e instanceof HttpError ? e.message : plainNetworkError(e);
    await d.setStatus({ failures, nextAttemptAt: d.now() + wait, lastError: msg, lastErrorAt: d.now(), ...partial() });
    return { kind: 'error', error: msg, retryInMs: wait };
  }
  await d.setStatus({ failures: 0, nextAttemptAt: undefined, lastSyncAt: d.now(), lastError: undefined, ...partial() });
  return { kind: 'ok', accepted, rejected: rejected.length, dropped413, remaining };

  function partial(): Partial<SyncStatus> {
    const p: Partial<SyncStatus> = {};
    if (accepted) p.lastAccepted = accepted;
    if (rejected.length) {
      p.rejectedTotal = (status.rejectedTotal ?? 0) + rejected.length;
      p.lastRejected = rejected.slice(0, 20);
    }
    return p;
  }
}
