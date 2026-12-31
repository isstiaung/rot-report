import { describe, expect, it } from 'vitest';
import { localSummaries, rollupAdd, rollupForget, rollupPrune, summarize, weekStartDay } from '../lib/rollup';
import { localDay } from '../lib/merge';
import { freshDb, item, span, visit } from './helpers';

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
// Wednesday 2026-12-16, 15:00 local
const NOW = new Date(2026, 11, 16, 15).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();

describe('local rollup', () => {
  it('summarizes today and this week for this device', async () => {
    const db = freshDb();
    await rollupAdd(db, [
      // today: HN front page twice (two checks), an article read, a served X feed
      visit({ id: 'v1', tz, domain: 'news.ycombinator.com', page_type: 'feed', surface: 'hn:front', arrival: 'chosen', started_at: at(16, 9), last_heartbeat_at: at(16, 9, 10), engaged_ms: 10 * 60_000 }),
      visit({ id: 'v2', tz, domain: 'news.ycombinator.com', page_type: 'feed', surface: 'hn:front', arrival: 'chosen', started_at: at(16, 9, 12), last_heartbeat_at: at(16, 9, 20), engaged_ms: 60_000 }),
      visit({ id: 'v3', tz, domain: 'news.ycombinator.com', page_type: 'feed', arrival: 'chosen', started_at: at(16, 13), last_heartbeat_at: at(16, 13, 5), engaged_ms: 5 * 60_000 }),
      visit({ id: 'v4', tz, domain: 'example.com', page_type: 'article', read_state: 'read', arrival: 'chosen', started_at: at(16, 10), last_heartbeat_at: at(16, 10, 8), engaged_ms: 8 * 60_000 }),
      visit({ id: 'v5', tz, domain: 'x.com', page_type: 'feed', surface: 'x:for_you', arrival: 'served', started_at: at(16, 11), last_heartbeat_at: at(16, 11, 3), engaged_ms: 3 * 60_000 }),
      item({ tz, visit_id: 'v5', platform: 'x', platform_item_id: '1', author: 'a', arrival: 'served', first_seen_at: at(16, 11) }),
      item({ tz, visit_id: 'v5', platform: 'x', platform_item_id: '2', author: 'a', arrival: 'served', first_seen_at: at(16, 11) }),
      item({ tz, visit_id: 'v5', platform: 'x', platform_item_id: '3', author: 'b', arrival: 'served', blocked_by: 'qf', first_seen_at: at(16, 11) }),
      item({ tz, visit_id: 'v1', platform: 'hn', platform_item_id: '9', arrival: 'chosen', first_seen_at: at(16, 9) }),
      span({ tz, id: 'm1', kind: 'media', started_at: at(16, 12), ended_at: at(16, 12, 30) }),
      // Monday: counts for the week only
      visit({ id: 'v6', tz, domain: 'example.com', page_type: 'article', read_state: 'skim', started_at: at(14, 20), last_heartbeat_at: at(14, 20, 1), engaged_ms: 60_000 }),
      // last Sunday: previous week, not counted
      visit({ id: 'v7', tz, domain: 'old.com', started_at: at(13, 20), last_heartbeat_at: at(13, 20, 1), engaged_ms: 99 * 60_000 }),
    ]);
    // A later heartbeat of v4 updates in place (max), and the blocked item is later seen
    await rollupAdd(db, [
      visit({ id: 'v4', tz, domain: 'example.com', page_type: 'article', read_state: 'read', started_at: at(16, 10), last_heartbeat_at: at(16, 10, 9), engaged_ms: 9 * 60_000 }),
    ]);
    const { today, week, weekStart } = await localSummaries(db, NOW);
    expect(weekStart).toBe('2026-12-14');
    expect(today.visits).toBe(5);
    expect(today.engagedMs).toBe((10 + 1 + 5 + 9 + 3) * 60_000);
    expect(today.checks).toBe(3); // HN 09:00 and 13:00 (09:12 is within 5 min of the 09:10 end) + X once
    expect(today.reads).toEqual({ read: 1, partial: 0, skim: 0 });
    expect(today.items).toMatchObject({ served: 2, chosen: 1, blocked: 1, total: 4 });
    expect(today.engagedByArrival.served).toBe(3 * 60_000);
    expect(today.topDomains[0]).toEqual({ domain: 'news.ycombinator.com', engagedMs: 16 * 60_000 });
    expect(today.topAccounts[0]).toEqual({ account: 'x:a', items: 2 });
    expect(today.mediaMs).toBe(30 * 60_000);
    expect(week.visits).toBe(6);
    expect(week.reads.skim).toBe(1);

    await rollupForget(db, (r) => r.kind === 'visit' && r.domain === 'x.com');
    expect((await localSummaries(db, NOW)).today.visits).toBe(4);
    await rollupPrune(db, NOW, 1);
    expect((await localSummaries(db, NOW)).week.visits).toBe(4); // Monday pruned (keep 1 day)
  });

  it('week starts on Monday; empty summary is zeros', () => {
    expect(weekStartDay(new Date(2026, 11, 20, 23).getTime())).toBe('2026-12-14'); // Sunday
    expect(weekStartDay(new Date(2026, 11, 21, 0, 30).getTime())).toBe('2026-12-21'); // Monday
    expect(summarize([], [], []).engagedMs).toBe(0);
    expect(localDay(Date.UTC(2026, 11, 15, 23, 30), 'Asia/Tokyo')).toBe('2026-12-16');
  });
});
