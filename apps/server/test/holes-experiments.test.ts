// 2026-12-22: rabbit holes, experiments and the shareable label.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { experiments } from '../src/experiments';
import { ingestRecords } from '../src/ingest';
import { rabbitHoles, usualTrigger } from '../src/rabbit';
import { loadSettings } from '../src/settings';
import { type TestEnv, apiReq, makeEnv, req, span, visit } from './helpers';

let t: TestEnv;
const MIN = 60_000, DAY = 86_400_000;
const mon = Date.UTC(2026, 11, 7, 9, 0);
const now = Date.UTC(2026, 11, 16, 12, 0);
const at = (domain: string, start: number, mins: number, over = {}) => {
  const v = visit({ url: `https://${domain}/p${start}`, domain, title: `On ${domain}`, started_at: start, last_heartbeat_at: start + mins * MIN, engaged_ms: mins * MIN, open_ms: mins * MIN, ...over });
  return [v, span({ visit_id: v.id, started_at: start, ended_at: start + mins * MIN })];
};
const exp = (b: unknown) => handleRequest(apiReq('/api/experiments', 'POST', b), t.env);

beforeAll(async () => {
  t = await makeEnv();
  await ingestRecords(t.env, [
    ...at('news.example', mon, 5), ...at('video.example', mon + 5 * MIN, 30), ...at('shop.example', mon + 36 * MIN, 5), // a hole
    ...at('news.example', mon + DAY, 10), ...at('video.example', mon + DAY + 10 * MIN, 25), // another
    ...at('book.example', mon + 2 * DAY, 60), // one long read: not a hole
    ...at('news.example', mon + 3 * DAY, 20), ...at('video.example', mon + 3 * DAY + 60 * MIN, 20), // a break in between
    ...at('video.example', mon + 7 * DAY, 14, { arrival: 'served' }), ...at('news.example', mon + 8 * DAY, 14),
  ], { tokenId: null, now });
});
afterAll(() => t.dispose());

describe('rabbit holes', () => {
  it('finds long sittings that wandered, with start, end and trigger; not single reads or separate sittings', async () => {
    const h = await rabbitHoles(t.env.DB, await loadSettings(t.env.DB), '2026-12-07');
    expect(h.map((x) => [x.first.domain, x.last.domain, x.focused_ms / MIN, x.most.domain])).toEqual([['news.example', 'shop.example', 40, 'video.example'], ['news.example', 'video.example', 35, 'video.example']]);
    expect(usualTrigger(h)).toEqual({ domain: 'news.example', n: 2 });
    expect(await (await handleRequest(req('/app?week=2026-12-07'), t.env)).text()).toContain('Rabbit holes');
  });
});

describe('experiments', () => {
  it('compares the same days a week apart, per day, for finished days only', async () => {
    expect((await exp({ name: ' No  video ', start_day: '2026-12-14', site: 'https://www.video.example/x' })).status).toBe(201);
    const [x] = await experiments(t.env.DB, await loadSettings(t.env.DB), now);
    expect(x).toMatchObject({ name: 'No video', site: 'video.example', state: 'running', days: 2 });
    expect(x!.during).toMatchObject({ minutes: 14 * MIN, served: 7 * MIN, site: 7 * MIN });
    expect(x!.before).toMatchObject({ minutes: 37.5 * MIN, site: 27.5 * MIN });
  });
  it('has no "before" without a recorded week, and none of either before it starts', async () => {
    await exp({ name: 'Early', start_day: '2026-12-10' });
    await exp({ name: 'Later', start_day: '2026-12-20' });
    const all = await experiments(t.env.DB, await loadSettings(t.env.DB), now);
    expect(all.find((x) => x.name === 'Early')!.before).toBeNull();
    expect(all.find((x) => x.name === 'Later')).toMatchObject({ state: 'planned', days: 0, during: null });
  });
  it('refuses bad ones, escapes names, and can be removed', async () => {
    expect((await exp({ name: '', start_day: '2026-12-14' })).status).toBe(400);
    expect((await exp({ name: 'x', start_day: 'soon' })).status).toBe(400);
    expect((await exp({ name: 'x', start_day: '2026-12-14', site: 'not a site' })).status).toBe(400);
    await exp({ name: '<img src=x>', start_day: '2026-12-14' });
    expect(await (await handleRequest(req('/app/goals'), t.env)).text()).not.toContain('<img src=x>');
    const [x] = await experiments(t.env.DB, await loadSettings(t.env.DB), now);
    expect((await handleRequest(apiReq(`/api/experiments/${x!.id}`, 'DELETE', {}), t.env)).status).toBe(200);
  });
});

describe('the shareable label', () => {
  it('carries totals only: no site or title anywhere in its data', async () => {
    const html = await (await handleRequest(req('/app/share?week=2026-12-07'), t.env)).text();
    const data = /id="share-json">([^<]*)</.exec(html)![1]!;
    expect(JSON.parse(data).total).toBeTruthy();
    for (const no of ['example', 'On ']) expect(data).not.toContain(no);
  });
});

it('forgetting everything removes experiments too', async () => {
  await forget(t.env.DB, 'all', '*', now);
  expect(await t.env.DB.prepare('SELECT count(*) AS n FROM experiment').first()).toEqual({ n: 0 });
});
