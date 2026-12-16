/**
 * Deletion tombstones (spec/api.md, spec/records.md). A tombstone covers a record when its target matches AND
 * the record's time (`started_at` for visits and focus spans, `first_seen_at` for items) is ≤ `at`; `visit`
 * tombstones (by id) always match. Used by hosts to purge buffered records.
 */
import type { Tombstone } from './settings';
import type { CaptureRecord } from './types';

export interface TombstoneContext {
  /** Domain of a visit by id, for items and focus spans (which carry only `visit_id`). */
  domainOfVisit?: (visitId: string) => string | undefined;
}

function recordTime(r: CaptureRecord): number {
  return r.type === 'item' ? r.first_seen_at : r.started_at;
}

function recordDomain(r: CaptureRecord, ctx: TombstoneContext): string | undefined {
  if (r.type === 'visit') return r.domain;
  return r.visit_id ? ctx.domainOfVisit?.(r.visit_id) : undefined;
}

/** `YYYY-MM-DD` of the record's time in the record's own UTC offset. */
export function recordDay(r: CaptureRecord): string {
  return new Date(recordTime(r) + r.utc_offset_min * 60_000).toISOString().slice(0, 10);
}

function domainMatches(domain: string, target: string): boolean {
  const d = domain.toLowerCase();
  const t = target.toLowerCase().replace(/^www\./, '');
  return d === t || d.endsWith(`.${t}`);
}

export function tombstoneCovers(r: CaptureRecord, t: Tombstone, ctx: TombstoneContext = {}): boolean {
  if (t.target_type === 'visit') {
    const id = r.type === 'visit' ? r.id : r.visit_id;
    return !!t.target && id === t.target;
  }
  if (recordTime(r) > t.at) return false;
  switch (t.target_type) {
    case 'all':
      return true;
    case 'day':
      return !!t.target && recordDay(r) === t.target;
    case 'domain': {
      const d = recordDomain(r, ctx);
      return !!t.target && !!d && domainMatches(d, t.target);
    }
    case 'account':
      return r.type === 'item' && !!r.author && `${r.platform}:${r.author}`.toLowerCase() === (t.target ?? '').toLowerCase();
    default:
      return false;
  }
}

export function coveredByAny(r: CaptureRecord, tombstones: readonly Tombstone[], ctx: TombstoneContext = {}): boolean {
  return tombstones.some((t) => tombstoneCovers(r, t, ctx));
}
