// 2026-12-22: rabbit holes, experiments and the shareable label.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { forget } from '../src/deletion';
import { MAX_EXPERIMENTS, createExperiment, experiments, siteFromInput, startRange } from '../src/experiments';
import { ingestRecords } from '../src/ingest';
import { rabbitHoles, siteOf, usualTrigger } from '../src/rabbit';
import { loadSettings } from '../src/settings';
import { addDays, localDay } from '../src/time';
import { type TestEnv, apiReq, makeEnv, req, span, visit } from './helpers';

let t: TestEnv;
const MIN = 60_000, DAY = 86_400_000;
const mon = Date.UTC(2026, 11, 7, 9, 0);
const now = Date.UTC(2026, 11, 16, 12, 0);
const at = (domain: string, start: number, mins: number, over = {}) => {
  const v = visit({ url: `https://${domain}/p${start}`, domain, title: `On ${domain}`, started_at: start, last_heartbeat_at: start + mins * MIN, engaged_ms: mins * MIN, open_ms: mins * MIN, ...over });
  return [v, span({ visit_id: v.id, started_at: start, ended_at: start + mins * MIN })];
};
/** Made as if today were `now`, so the test doesn't depend on the day it is run. */
const exp = async (b: Record<string, unknown>) => createExperiment(t.env.DB, await loadSettings(t.env.DB), b, now);
const api = (b: unknown) => handleRequest(apiReq('/api/experiments', 'POST', b), t.env);

beforeAll(async () => {
  t = await makeEnv();
  await ingestRecords(t.env, [
    visit({ url: 'https://first.example/', domain: 'first.example', started_at: mon - DAY, engaged_ms: MIN, open_ms: MIN }), // recording began the day before
    ...at('news.example', mon, 5), ...at('video.example', mon + 5 * MIN, 30), ...at('shop.example', mon + 36 * MIN, 5), // a hole
    ...at('news.example', mon + DAY, 10), ...at('video.example', mon + DAY + 10 * MIN, 25), // another
    ...at('book.example', mon + 2 * DAY, 60), // one long read: not a hole
    ...at('news.example', mon + 3 * DAY, 20), ...at('video.example', mon + 3 * DAY + 60 * MIN, 20), // a break in between
    ...at('video.example', mon + 7 * DAY, 14, { arrival: 'served' }), ...at('news.example', mon + 8 * DAY, 14, { arrival: 'redirect_blocked' }),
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

describe('rabbit holes: what counts as a site, and which week', () => {
  const settings = () => loadSettings(t.env.DB);
  const sun = Date.UTC(2027, 0, 3, 23, 30); // Sunday 3 Jan, half an hour before the week of 4 Jan
  beforeAll(async () => {
    await ingestRecords(t.env, [
      // A sitting that crosses Sunday midnight.
      ...at('late.example', sun, 25), ...at('later.example', sun + 25 * MIN, 25),
      // 40 minutes on one site with a two-second look at another.
      ...at('long.example', sun + 2 * DAY, 40),
      ...(() => { const v = visit({ url: 'https://glance.example/', domain: 'glance.example', started_at: sun + 2 * DAY + 40 * MIN }); return [v, span({ visit_id: v.id, started_at: sun + 2 * DAY + 40 * MIN, ended_at: sun + 2 * DAY + 40 * MIN + 2000 })]; })(),
      // The phone and desktop hosts of one site.
      ...at('m.tube.example', sun + 3 * DAY, 20), ...at('www.tube.example', sun + 3 * DAY + 20 * MIN, 20),
    ], { tokenId: null, now: sun + 5 * DAY });
  });

  it('a sitting belongs, whole, to the week it started in', async () => {
    const before = await rabbitHoles(t.env.DB, await settings(), '2026-12-28');
    expect(before.map((h) => [h.first.domain, h.last.domain, h.focused_ms / MIN])).toEqual([['late.example', 'later.example', 50]]);
    expect(await rabbitHoles(t.env.DB, await settings(), '2027-01-04')).toEqual([]);
    // The other two sittings are there, and are not holes: one site and a glance, and two hosts of one site.
    expect(await t.env.DB.prepare('SELECT count(*) AS n FROM focus_span WHERE started_at >= ?').bind(sun + DAY).first()).toEqual({ n: 4 });
  });

  it('a glance at another site, or another host of the same site, is not wandering', () => {
    // Covered by the empty week above; the rule itself:
    expect(siteOf('m.youtube.com')).toBe('youtube.com');
    expect(siteOf('www.tube.example')).toBe(siteOf('m.tube.example'));
    expect(siteOf('news.bbc.co.uk')).toBe('bbc.co.uk');
    expect(siteOf('someone.substack.com')).toBe('someone.substack.com');
    expect(siteOf('example.com')).toBe('example.com');
  });
});

describe('experiments', () => {
  it('compares the same days a week apart, per day, for finished days only', async () => {
    expect(await exp({ name: ' No  video ', start_day: '2026-12-14', site: 'https://www.video.example:8443/x?y=1#z' })).toEqual({ ok: true });
    const [x] = await experiments(t.env.DB, await loadSettings(t.env.DB), now);
    expect(x).toMatchObject({ name: 'No video', site: 'video.example', state: 'running', days: 2 });
    // A blocked redirect counts as served, as on the Week page.
    expect(x!.during).toMatchObject({ minutes: 14 * MIN, served: 14 * MIN, site: 7 * MIN });
    expect(x!.before).toMatchObject({ minutes: 37.5 * MIN, site: 27.5 * MIN });
  });
  it('has no "before" unless whole days were recorded then, and none of either before it starts', async () => {
    await exp({ name: 'Early', start_day: '2026-12-10' });
    // Recording began on 6 Dec: a part day, so it can't stand for a whole one.
    await exp({ name: 'Part day', start_day: '2026-12-13' });
    await exp({ name: 'Later', start_day: '2026-12-20' });
    const all = await experiments(t.env.DB, await loadSettings(t.env.DB), now);
    expect(all.find((x) => x.name === 'Early')!.before).toBeNull();
    expect(all.find((x) => x.name === 'Part day')).toMatchObject({ before: null, days: 3 });
    expect(all.find((x) => x.name === 'Later')).toMatchObject({ state: 'planned', days: 0, during: null });
    // Running ones first, then planned, then finished.
    await exp({ name: 'Done', start_day: '2026-12-01' });
    expect((await experiments(t.env.DB, await loadSettings(t.env.DB), now)).map((x) => x.state)).toEqual(['running', 'running', 'running', 'planned', 'done']);
  });
  it('says which field is wrong and why; a start day has to be near today', async () => {
    expect(await exp({ name: '', start_day: '2026-12-14' })).toMatchObject({ ok: false, field: 'name' });
    expect(await exp({ name: 'x', start_day: 'soon' })).toMatchObject({ ok: false, field: 'start_day' });
    expect(await exp({ name: 'x', start_day: '2026-12-14', site: 'not a site' })).toMatchObject({ ok: false, field: 'site', message: expect.stringContaining('web address') });
    const s = await loadSettings(t.env.DB);
    expect(startRange(s, now)).toEqual({ min: '2026-10-17', max: '2027-01-15' });
    expect(await exp({ name: 'x', start_day: '2026-10-16' })).toMatchObject({ ok: false, field: 'start_day', message: 'The start day has to be between 17 Oct 2026 and 15 Jan 2027.' });
    expect(await exp({ name: 'x', start_day: '2027-01-16' })).toMatchObject({ ok: false, field: 'start_day' });
    expect(await exp({ name: 'x', start_day: '1900-01-01' })).toMatchObject({ ok: false, field: 'start_day' });
    expect(siteFromInput('HTTPS://user@www.Example.com:8080/a?b#c')).toBe('example.com');
    expect(siteFromInput('x.com?utm=1')).toBe('x.com');
    expect(siteFromInput('  ')).toBe('');
    expect(siteFromInput('localhost')).toBeNull();
  });
  it('through the API: a plain sentence and the field on a refusal, escaped names, the date limits on the form, and removal', async () => {
    const today = localDay(Date.now(), 'UTC');
    const bad = await api({ name: 'x', start_day: today, site: 'not a site' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ field: 'site', description: expect.stringContaining('The site to watch') });
    expect((await api({ name: 'x', start_day: addDays(today, 31) })).status).toBe(400);
    expect((await api({ name: '<img src=x>', start_day: today })).status).toBe(201);
    const html = await (await handleRequest(req('/app/goals'), t.env)).text();
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain(`min="${addDays(today, -60)}" max="${addDays(today, 30)}"`);
    const mine = (await experiments(t.env.DB, await loadSettings(t.env.DB))).find((x) => x.name === '<img src=x>')!;
    expect((await handleRequest(apiReq(`/api/experiments/${mine.id}`, 'DELETE', {}), t.env)).status).toBe(200);
  });
  it('lists every one, and stops at the most it keeps with a reason', async () => {
    const have = (await t.env.DB.prepare('SELECT count(*) AS n FROM experiment').first<{ n: number }>())!.n;
    for (let i = have; i < MAX_EXPERIMENTS; i++) expect(await exp({ name: `Filler ${i}`, start_day: '2026-11-20' })).toEqual({ ok: true });
    expect(await experiments(t.env.DB, await loadSettings(t.env.DB), now)).toHaveLength(MAX_EXPERIMENTS);
    expect(await exp({ name: 'One too many', start_day: '2026-12-14' })).toMatchObject({ ok: false, field: null, message: expect.stringContaining(`${MAX_EXPERIMENTS} experiments`) });
  });
});

describe('the shareable label', () => {
  it('carries totals only: no site or title anywhere in its data', async () => {
    const html = await (await handleRequest(req('/app/share?week=2026-12-07'), t.env)).text();
    const data = /id="share-json">([^<]*)</.exec(html)![1]!;
    expect(JSON.parse(data).total).toBeTruthy();
    for (const no of ['example', 'On ']) expect(data).not.toContain(no);
  });
  it('is offered for a finished week only, and is tall enough for its key', async () => {
    expect(await (await handleRequest(req('/app?week=2026-12-07'), t.env)).text()).toContain('Make a picture to share');
    const html = await (await handleRequest(req('/app/share?week=2026-12-07'), t.env)).text();
    expect(html).toMatch(/<canvas id="share-label" width="1080" height="1350"/);
    // The week that is still running: no label yet.
    const running = await (await handleRequest(req('/app/share?week=current'), t.env)).text();
    expect(running).toContain('isn’t over yet');
    expect(running).not.toContain('id="share-json"');
  });
});

it('forgetting everything removes experiments too', async () => {
  await forget(t.env.DB, 'all', '*', now);
  expect(await t.env.DB.prepare('SELECT count(*) AS n FROM experiment').first()).toEqual({ n: 0 });
});
