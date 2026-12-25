// Deletion tombstones (spec/api.md settings.tombstones, PRD §11.6). Devices purge matching
// buffered records and stop sending them.
//
// Scope used here: a tombstone covers records that happened at or before its `at` (a "forget"
// is about the past), except `visit` tombstones, which name one visit and cover it whenever its
// records arrive. Items and focus spans carry no domain, so `domain` tombstones reach them
// through their visit (`visitDomain` lookup).
import type { CaptureRecord } from '@rot-report/core';
import { localDay, recordTime } from './merge';
import type { Tombstone } from './types';

function domainMatches(domain: string, target: string): boolean {
  const d = domain.toLowerCase().replace(/^www\./, '');
  const t = target.toLowerCase().replace(/^www\./, '');
  return d === t || d.endsWith(`.${t}`);
}

export function tombstoneCovers(
  r: CaptureRecord,
  t: Tombstone,
  visitDomain: (visitId: string) => string | undefined = () => undefined,
): boolean {
  const visitId = r.type === 'visit' ? r.id : r.visit_id;
  const target = t.target ?? '';
  if (t.target_type === 'visit') return visitId === target;
  if (recordTime(r) > t.at) return false;
  switch (t.target_type) {
    case 'all':
      return true;
    case 'day':
      return localDay(recordTime(r), r.tz) === target;
    case 'domain': {
      const d = r.type === 'visit' ? r.domain : visitId ? visitDomain(visitId) : undefined;
      return !!d && domainMatches(d, target);
    }
    case 'account': {
      if (r.type !== 'item' || !r.author) return false;
      const i = target.indexOf(':');
      const platform = target.slice(0, i);
      const author = target.slice(i + 1);
      return r.platform === platform && r.author.toLowerCase() === author.toLowerCase();
    }
    default:
      return false;
  }
}

export function coveredByAny(r: CaptureRecord, ts: readonly Tombstone[], visitDomain?: (id: string) => string | undefined): boolean {
  return ts.some((t) => tombstoneCovers(r, t, visitDomain));
}
