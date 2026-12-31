import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngagedClock } from '../src/engaged-clock';
import { coveredByAny, recordDay, tombstoneCovers } from '../src/tombstones';
import type { FocusSpanRecord, ItemRecord, VisitRecord } from '../src/types';
import { compareDefinitionVersions } from '../src/version';
import { cell, feedHtml, setup, T0 } from './helpers/page';

afterEach(() => vi.useRealTimers());

describe('EngagedClock closes spans on the state change itself', () => {
  it('setVisible(false) at the same instant as the last advance closes the span (endVisit mirror)', () => {
    const c = new EngagedClock(0, { idleCutoffMs: 30_000 });
    c.setVisible(true, 0);
    c.setFocused(true, 0);
    c.input(0);
    expect(c.engagedMs(5_000)).toBe(5_000); // advance to 5 s
    c.setVisible(false, 5_000); // same timestamp
    expect(c.drainClosedSpans(5_000)).toEqual([{ start: 0, end: 5_000 }]);
    expect(c.engagedSpans(5_000)).toEqual([]);
  });

  it('pagehide emits the final focused span', () => {
    const h = setup({ html: feedHtml('') });
    h.advance(4_000);
    h.c.flush(); // advances the clock to now
    h.win.dispatchEvent(new h.win.Event('pagehide'));
    expect(h.spans()).toEqual([expect.objectContaining({ kind: 'focused', started_at: T0, ended_at: T0 + 4_000 })]);
    h.c.stop();
  });
});

describe('definition versions', () => {
  it('compares the date as a string, then -n as an integer', () => {
    expect(compareDefinitionVersions('2026.12.17-10', '2026.12.17-9')).toBeGreaterThan(0);
    expect(compareDefinitionVersions('2026.12.17-2', '2026.12.17-2')).toBe(0);
    expect(compareDefinitionVersions('2026.12.18-1', '2026.12.17-99')).toBeGreaterThan(0);
    expect(compareDefinitionVersions('2025.01.01-5', '2026.01.01-1')).toBeLessThan(0);
  });
});

describe('tombstones', () => {
  const base = { schema_version: 1, collector_version: '0.1.0', device_id: 'd', tz: 'Europe/London', utc_offset_min: 60 };
  const visit = { ...base, type: 'visit', id: 'V1', domain: 'news.example.com', started_at: 1_000 } as VisitRecord;
  const item = { ...base, type: 'item', id: 'I1', visit_id: 'V1', platform: 'x', author: 'SomeUser', first_seen_at: 2_000 } as ItemRecord;
  const span = { ...base, type: 'focus_span', id: 'S1', visit_id: 'V1', started_at: 1_500, ended_at: 1_900, kind: 'focused' } as FocusSpanRecord;
  const ctx = { domainOfVisit: (id: string) => (id === 'V1' ? 'news.example.com' : undefined) };

  it('target must match and the record must not be newer than `at`', () => {
    expect(tombstoneCovers(visit, { target_type: 'domain', target: 'example.com', at: 5_000 })).toBe(true);
    expect(tombstoneCovers(visit, { target_type: 'domain', target: 'example.com', at: 500 })).toBe(false); // newer visit: recorded again
    expect(tombstoneCovers(visit, { target_type: 'domain', target: 'other.com', at: 5_000 })).toBe(false);
    expect(tombstoneCovers(item, { target_type: 'domain', target: 'example.com', at: 5_000 }, ctx)).toBe(true);
    expect(tombstoneCovers(span, { target_type: 'domain', target: 'example.com', at: 5_000 }, ctx)).toBe(true);
    expect(tombstoneCovers(item, { target_type: 'account', target: 'x:someuser', at: 5_000 })).toBe(true);
    expect(tombstoneCovers(item, { target_type: 'account', target: 'x:someuser', at: 1_999 })).toBe(false);
    expect(tombstoneCovers(visit, { target_type: 'all', at: 1_000 })).toBe(true);
  });

  it('visit-id tombstones always match, whatever the time', () => {
    expect(tombstoneCovers(item, { target_type: 'visit', target: 'V1', at: 0 })).toBe(true);
    expect(tombstoneCovers(visit, { target_type: 'visit', target: 'V1', at: 0 })).toBe(true);
    expect(coveredByAny(visit, [{ target_type: 'visit', target: 'V2', at: 9e12 }])).toBe(false);
  });

  it('day uses the record’s own UTC offset', () => {
    const late = { ...visit, started_at: Date.UTC(2026, 11, 16, 23, 30), utc_offset_min: 60 };
    expect(recordDay(late)).toBe('2026-12-17');
    expect(tombstoneCovers(late, { target_type: 'day', target: '2026-12-17', at: Date.UTC(2026, 11, 18) })).toBe(true);
  });
});

describe('collector.itemFor', () => {
  it('returns the tracked item around an element, with its arrival', () => {
    const h = setup({ html: feedHtml(cell('a1') + cell('ad1', { ad: true })) });
    const [a1, ad1] = [...h.doc.querySelectorAll('.cell')] as Element[];
    expect(h.c.itemFor(a1!.querySelector('a.permalink')!)).toEqual({ platform: 'feedsite', platform_item_id: 'a1', arrival: 'served' });
    expect(h.c.itemFor(ad1!.querySelector('.body')!)).toEqual({ platform: 'feedsite', platform_item_id: 'ad1', arrival: 'served' });
    expect(h.c.itemFor(h.doc.body)).toBeNull();
    h.c.stop();
  });
});
