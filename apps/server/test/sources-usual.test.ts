// The Sources page's "vs usual" in someone's first weeks: the usual is an average over the earlier weeks that have
// records, and a first week that started part-way through counts as one of them (as it does on the Week page).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { ingestRecords } from '../src/ingest';
import { addDays, weekStartOf } from '../src/time';
import { type TestEnv, makeEnv, req, visit } from './helpers';

const MIN = 60_000;
const DAY = 86_400_000;

describe('Sources: the usual week while history is short', () => {
  let t: TestEnv;
  // The week before the current one, so it is complete whenever the test runs.
  const week = addDays(weekStartOf(Date.now(), 'UTC'), -7);
  const start = Date.parse(`${week}T00:00:00Z`);
  const row = (html: string, domain: string) => html.match(new RegExp(`<tr[^>]*>(?:(?!</tr>)[\\s\\S])*${domain.replace('.', '\\.')}(?:(?!</tr>)[\\s\\S])*</tr>`))?.[0] ?? '';
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  beforeAll(async () => {
    t = await makeEnv();
    const v = (at: number, minutes: number) => visit({ started_at: at, last_heartbeat_at: at + minutes * MIN, open_ms: minutes * MIN, engaged_ms: minutes * MIN });
    await ingestRecords(t.env, [
      // The first records ever: a Wednesday, 12 days before the week shown. That first week is a part-week.
      v(start - 12 * DAY + 10 * 3_600_000, 60),
      // The full week before the one shown.
      v(start - 5 * DAY + 10 * 3_600_000, 60),
      // The week shown.
      v(start + 2 * DAY + 10 * 3_600_000, 30),
    ] as never, { tokenId: null });
  });
  afterAll(() => t.dispose());

  it('averages over both earlier weeks, not just the full one', async () => {
    const html = await (await handleRequest(req(`/app/sources?week=${week}`), t.env)).text();
    // 60 + 60 minutes over two earlier weeks is a usual of 1 h, so 30 minutes is 30 less. (Counting only the full
    // week made the usual 2 h and this "−1 h 30 min".)
    expect(text(row(html, 'example.com'))).toContain('−30 min');
    expect(text(html)).toContain('Usual is your average over the 2 weeks before this one');
  });

  it('has no usual when nothing was recorded before the week shown', async () => {
    const first = addDays(week, -14);
    const html = await (await handleRequest(req(`/app/sources?week=${first}`), t.env)).text();
    expect(text(html)).toContain('Comparisons start once there is a week before this one');
  });
});
