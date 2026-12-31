// Fixes from the pre-release review (2026-12-20): job messages, goals with nothing recorded, the label on the last day
// and in a first week.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleRequest } from '../src/app';
import { JOB_MESSAGE, SCRIPT, CSS, factsLabel, goalStatus } from '../src/dashboard';
import { ingestRecords } from '../src/ingest';
import { computeWeek, shownTargets, unmeasured } from '../src/panels';
import { type Settings, loadSettings, saveSettings } from '../src/settings';
import { renderWeeklyEmail } from '../src/weekly';
import { type TestEnv, makeEnv, req, visit } from './helpers';

const at = (iso: string) => Date.parse(iso);

describe('Health page job buttons say what happened', () => {
  const jobMessage = new Function(`${JOB_MESSAGE}; return jobMessage;`)() as (job: string, r: unknown) => string;
  const all: [string, unknown][] = [
    ['backup', { status: 'not_configured' }],
    ['backup', { status: 'ok', key: 'k', bytes: 2_500_000, deleted: [] }],
    ['sort', { status: 'sorted', pages: 3, posts: 40, sorted: 41, expired: 0, problem: null }],
    ['sort', { status: 'sorted', pages: 1, posts: 0, sorted: 1, expired: 0 }],
    ['sort', { status: 'nothing_to_do', expired: 0 }],
    ['sort', { status: 'ai_off', expired: 2 }],
    ['sort', { status: 'budget_reached', expired: 0 }],
    ['daily', { day: '2026-12-19', canary: [] }],
    ['daily', { day: '2026-12-19', canary: [{ platform: 'x' }] }],
    ['weekly', { status: 'sent', week_start: '2026-12-07' }],
    ['weekly', { status: 'email_off', week_start: '2026-12-07' }],
    ['weekly', { status: 'error', week_start: '2026-12-07', error: 'no EMAIL binding' }],
    ['rules', { updated: 4 }],
  ];

  it('never shows the raw reply, and never says Done for something that did not happen', () => {
    for (const [job, r] of all) {
      const m = jobMessage(job, r);
      expect(m, `${job} ${JSON.stringify(r)}`).not.toMatch(/[{}"]|status|not_configured|undefined|NaN/);
      expect(m.length).toBeGreaterThan(4);
    }
    expect(jobMessage('backup', { status: 'not_configured' })).toMatch(/^Backups aren't set up/);
    expect(jobMessage('backup', { status: 'not_configured' })).not.toMatch(/Done|Backed up/);
    expect(jobMessage('backup', { status: 'ok', bytes: 2_500_000 })).toBe('Backed up (2.4 MB).');
    expect(jobMessage('sort', { status: 'sorted', pages: 3, posts: 40, sorted: 41 })).toBe('Sorted 41 pages and posts; 2 others could not be sorted this time.');
    expect(jobMessage('sort', { status: 'sorted', pages: 1, posts: 0, sorted: 1 })).toBe('Sorted 1 page or post.');
    expect(jobMessage('sort', { status: 'sorted', pages: 1, posts: 0, sorted: 0, problem: 'OpenAI could not sort: HTTP 529' })).toBe('Sorted 0 pages and posts; 1 other could not be sorted this time. OpenAI could not sort: HTTP 529');
    expect(jobMessage('sort', { status: 'ai_off' })).toMatch(/^Nothing sorted/);
    expect(jobMessage('daily', { day: '2026-12-19', canary: [] })).toBe('Checked 2026-12-19: no adapter problems found.');
    expect(jobMessage('weekly', { status: 'email_off' })).toMatch(/^Not sent/);
    expect(jobMessage('weekly', { status: 'error', error: 'no EMAIL binding' })).toBe('Not sent: no EMAIL binding');
  });

  it('is part of the page script, which no longer toasts JSON', () => {
    expect(SCRIPT).toContain('toast(jobMessage(d.job,r))');
    expect(SCRIPT).not.toContain('JSON.stringify(r)');
  });

  it('page script and styles hold nothing that would end their template literal', () => {
    for (const src of [SCRIPT, CSS]) {
      expect(src).not.toContain('`');
      expect(src).not.toContain('${');
      expect(src).not.toContain("\\'");
    }
  });
});

describe('goals and the label', () => {
  let t: TestEnv;
  let settings: Settings;
  beforeAll(async () => {
    t = await makeEnv();
    await saveSettings(t.env.DB, {
      home_tz: 'UTC',
      goals: {
        more_of: [], less_of: [],
        targets: [
          { id: 'news', kind: 'category_minutes_per_day', category: 'news', op: '<=', value: 30 },
          { id: 'checks', kind: 'checks_per_day', op: '<=', value: 10 },
          { id: 'early', kind: 'no_feeds_before', hour: 10 },
          { id: 'long', kind: 'long_reads_per_week', op: '>=', value: 3 },
        ],
      },
    } as unknown as Partial<Settings>);
    settings = await loadSettings(t.env.DB);
  });
  afterAll(() => t.dispose());

  const WEEK = '2026-12-14'; // Monday; Sunday is the 20th
  const sunday = at('2026-12-20T12:00:00Z');

  it('nothing recorded: no goal is on or off target, on the page, in the email and for Claude', async () => {
    expect(settings.goals.targets).toHaveLength(4);
    const p = await computeWeek(t.env.DB, settings, WEEK, sunday);
    expect(p.has_data).toBe(false);
    for (const g of p.goals.targets) expect(g).toMatchObject({ actual: null, met: null });
    expect(p.goals.targets.every((g) => g.days_met === undefined)).toBe(true);
    for (const g of p.goals.targets) {
      expect(goalStatus(g)).toContain('not enough data yet');
      expect(goalStatus(g)).not.toMatch(/on target|off target|of \d+ days/);
    }
    const mail = renderWeeklyEmail('http://localhost:8787', p, { narrative: null, question: null, note: null });
    expect(mail.text).toContain('not enough data yet');
    // A week stored before this fix (met: true with nothing recorded) is corrected when shown.
    const old = { has_data: false, goals: { ...p.goals, targets: [{ id: 'news', label: 'news ≤ 30 min a day', op: '<=' as const, target: 30, actual: 0, unit: 'min/day', met: true, days_met: 7, days: 7 }] } };
    expect(shownTargets(old)[0]).toEqual(unmeasured(old.goals.targets[0]!));
  });

  it('the last day of the week says so; a first week has no "vs usual" column', async () => {
    const empty = await computeWeek(t.env.DB, settings, WEEK, sunday);
    const label = factsLabel(empty);
    expect(label).toContain('Last day of the week');
    expect(label).not.toContain('7 of 7 days so far');
    expect(label).not.toContain('vs usual');
    expect(label).not.toContain('class="d"');
    expect(label).toContain('No usual yet');
    expect(factsLabel(await computeWeek(t.env.DB, settings, WEEK, at('2026-12-16T12:00:00Z')))).toContain('3 of 7 days so far');
    expect(factsLabel(await computeWeek(t.env.DB, settings, '2026-12-07', sunday))).toContain('7 of 7 days<br>');
  });

  it('with something recorded: goals are judged again, and a week with an earlier week on record compares with it', async () => {
    const now = at('2026-12-20T12:00:00Z');
    const v0 = visit({ url: 'https://example.org/a', domain: 'example.org', started_at: at('2026-12-09T09:00:00Z'), last_heartbeat_at: at('2026-12-09T09:10:00Z'), engaged_ms: 600_000, open_ms: 600_000 });
    const v1 = visit({ url: 'https://example.org/b', domain: 'example.org', started_at: at('2026-12-15T09:00:00Z'), last_heartbeat_at: at('2026-12-15T09:10:00Z'), engaged_ms: 600_000, open_ms: 600_000 });
    const r = await ingestRecords(t.env, [v0, v1], { tokenId: null, now });
    expect(r.rejected).toEqual([]);
    const p = await computeWeek(t.env.DB, settings, WEEK, sunday);
    expect(p.has_data).toBe(true);
    const news = p.goals.targets.find((g) => g.id === 'news')!;
    expect(news).toMatchObject({ actual: 0, met: true, days_met: 7, days: 7 });
    expect(goalStatus(news)).toContain('on target');
    expect(goalStatus(news)).toContain('7 of 7 days');
    const label = factsLabel(p);
    expect(label).toContain('<b>vs usual</b>');
    expect(label).toContain('class="d"');
    const html = await (await handleRequest(req(`/app?week=${WEEK}`), t.env)).text();
    expect(html).toContain('Attention Facts');
    const goals = await (await handleRequest(req('/app/goals'), t.env)).text();
    expect(goals).not.toMatch(/\d\/\d days/);
  });

  it('the UTC-default banner is on the Week page too (the page that counts days and weeks)', async () => {
    await t.env.DB.prepare(`INSERT INTO device (device_id, source, collector_version, tz, first_seen_at, last_seen_at) VALUES ('DEVTZ', 'extension', '0.1.9', 'Asia/Kolkata', 1, 9999999999999)`).run();
    for (const path of ['/app', '/app/sources']) expect(await (await handleRequest(req(path), t.env)).text(), path).toContain('Set your home time zone');
    expect(await (await handleRequest(req('/app/settings'), t.env)).text()).not.toContain('Set your home time zone');
  });
});
