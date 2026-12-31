// The guided setup (scripts/setup.mjs), run against a stand-in for wrangler: no network, no Cloudflare account.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url).href);
const AUD = 'a'.repeat(64);
const ANSWERS = { hostname: 'rotreport.example.com', email: 'owner@example.com', access_aud: AUD, access_team_domain: 'my-team.cloudflareaccess.com' };
let dir: string;

/**
 * A stand-in for wrangler: remembers what was created, lists it the way wrangler does, and logs every call. Like the
 * real one, plain "whoami" succeeds even when nobody is signed in; only "whoami --json" fails then.
 */
const STUB = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const file = path.join(process.env.STUB_DIR, 'state.json');
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { kv: [], d1: [], calls: [], secrets: {} };
const a = process.argv.slice(2);
state.calls.push(a.join(' '));
const cmd = a.slice(0, 3).join(' ');
let code = process.env.STUB_FAIL && a.join(' ').startsWith(process.env.STUB_FAIL) ? 1 : 0;
if (a[0] === 'whoami') { if (a.includes('--json') && process.env.STUB_SIGNED_OUT) code = 1; else console.log('{"email":"someone"}'); }
else if (code) {}
else if (cmd === 'kv namespace list') console.log(JSON.stringify(state.kv));
else if (cmd === 'kv namespace create') state.kv.push({ id: 'c'.repeat(32), title: a[3] });
else if (a[0] === 'd1' && a[1] === 'list') console.log(' ⛅️ wrangler\\n' + JSON.stringify(state.d1));
else if (a[0] === 'd1' && a[1] === 'create') state.d1.push({ uuid: '11111111-2222-3333-4444-555555555555', name: a[2] });
else if (a[0] === 'd1' && a[1] === 'execute') console.log(JSON.stringify([{ results: process.env.STUB_OLD ? [{ name: 'text' }] : [], success: true }]));
else if (a[0] === 'secret' && a[1] === 'list') console.log(JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: 'secret_text' }))));
else if (a[0] === 'secret' && a[1] === 'put') state.secrets[a[2]] = fs.readFileSync(0, 'utf8').trim();
fs.writeFileSync(file, JSON.stringify(state));
process.exit(code);
`;

const setup = (answers: Record<string, string>, extra: Record<string, string> = {}, args: string[] = []) =>
  spawnSync(process.execPath, [join(root, 'scripts', 'setup.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, RR_SETUP_DIR: dir, RR_SETUP_WRANGLER: join(dir, 'wrangler-stub'), RR_SETUP_ANSWERS: JSON.stringify(answers), STUB_DIR: dir, ...extra },
  });
const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { kv: unknown[]; d1: { name: string }[]; calls: string[]; secrets: Record<string, string> };
const mine = () => JSON.parse(readFileSync(join(dir, 'deployment.local.json'), 'utf8')) as Record<string, string>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rr-setup-'));
  copyFileSync(join(root, 'wrangler.jsonc'), join(dir, 'wrangler.jsonc'));
  writeFileSync(join(dir, 'wrangler-stub'), STUB);
  chmodSync(join(dir, 'wrangler-stub'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OLD_DB = { kv: [], d1: [{ uuid: '99999999-2222-3333-4444-555555555555', name: 'rotreport' }], calls: [], secrets: {} };
const seed = (st: unknown) => writeFileSync(join(dir, 'state.json'), JSON.stringify(st));

describe('guided setup', () => {
  it('creates the storage, writes your settings file, creates the tables, deploys, then sets the two secrets', () => {
    const r = setup(ANSWERS);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(mine()).toEqual({
      hostname: 'rotreport.example.com',
      email_from: 'weekly@rotreport.example.com',
      kv_namespace_id: 'c'.repeat(32),
      d1_database_name: 'rotreport',
      d1_database_id: '11111111-2222-3333-4444-555555555555',
      access_aud: AUD,
      access_team_domain: 'my-team.cloudflareaccess.com',
    });
    const s = state();
    const order = ['kv namespace create rotreport-oauth', 'd1 create rotreport', 'r2 bucket create rotreport-backups', 'email sending enable rotreport.example.com', 'd1 migrations apply DB --remote', 'deploy', 'secret put ALLOWED_EMAILS', 'secret put EMAIL_TO'];
    const at = order.map((o) => s.calls.findIndex((c) => c.startsWith(o)));
    expect(at.every((n) => n >= 0), s.calls.join('\n')).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(s.secrets).toEqual({ ALLOWED_EMAILS: 'owner@example.com', EMAIL_TO: 'owner@example.com' });
    // Wrangler is told not to write your ids into the shared file, so its own question never comes up.
    for (const c of s.calls.filter((x) => / create /.test(x))) expect(c).toContain('--update-config=false');
    // Deploys with the generated config, which holds your values; the shared wrangler.jsonc is left as it was.
    expect(s.calls.find((c) => c.startsWith('deploy'))).toContain('wrangler.local.jsonc');
    expect(readFileSync(join(dir, 'wrangler.local.jsonc'), 'utf8')).toContain('rotreport.example.com');
    expect(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')).toBe(readFileSync(join(root, 'wrangler.jsonc'), 'utf8'));
    expect(r.stdout).toContain('https://rotreport.example.com/app');
  });

  it('run again, it creates nothing twice and leaves the list of allowed emails alone', () => {
    expect(setup(ANSWERS).status).toBe(0);
    const st = state();
    st.secrets.ALLOWED_EMAILS = 'owner@example.com,partner@example.com';
    seed(st);
    const again = setup(ANSWERS);
    expect(again.status, again.stdout + again.stderr).toBe(0);
    expect(state().calls.filter((c) => /^(kv namespace|d1) create/.test(c)).map((c) => c.replace(' --update-config=false', ''))).toEqual(['kv namespace create rotreport-oauth', 'd1 create rotreport']);
    expect(state().secrets.ALLOWED_EMAILS).toBe('owner@example.com,partner@example.com');
    expect(again.stdout).toContain('ALLOWED_EMAILS: already set, left as it is');
  });

  it('when it cannot read which secrets are set, it replaces none of them and says what to run', () => {
    expect(setup(ANSWERS).status).toBe(0);
    const st = state();
    st.secrets.ALLOWED_EMAILS = 'owner@example.com,partner@example.com';
    seed(st);
    const again = setup(ANSWERS, { STUB_FAIL: 'secret list' });
    expect(again.status, again.stdout + again.stderr).toBe(0);
    expect(state().secrets.ALLOWED_EMAILS).toBe('owner@example.com,partner@example.com');
    expect(state().calls.filter((c) => c.startsWith('secret put'))).toHaveLength(2);
    expect(again.stdout).toContain('ALLOWED_EMAILS: could not check whether it is already set, so it was not changed');
    expect(again.stdout).toContain('npm run cf -- secret put EMAIL_TO');
  });

  it('a corrected address also corrects the sender address made from it, but not one you chose yourself', () => {
    expect(setup({ ...ANSWERS, hostname: 'rotreprot.example.com' }).status).toBe(0);
    expect(mine().email_from).toBe('weekly@rotreprot.example.com');
    expect(setup(ANSWERS).status).toBe(0);
    expect(mine()).toMatchObject({ hostname: 'rotreport.example.com', email_from: 'weekly@rotreport.example.com' });
    writeFileSync(join(dir, 'deployment.local.json'), JSON.stringify({ ...mine(), email_from: 'letters@mail.example.com' }));
    expect(setup({ ...ANSWERS, hostname: 'rr.example.com' }).status).toBe(0);
    expect(mine()).toMatchObject({ hostname: 'rr.example.com', email_from: 'letters@mail.example.com' });
  });

  it('a "new" database name that is already in use is refused, not taken over', () => {
    seed({ ...OLD_DB, d1: [...OLD_DB.d1, { uuid: '77777777-2222-3333-4444-555555555555', name: 'notes' }] });
    const r = setup({ ...ANSWERS, database: 'notes' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('You already have a database called "notes" too');
    expect(state().calls.some((c) => /migrations apply|^deploy|d1 create/.test(c))).toBe(false);
  });

  it('a database with the same name is only used if you say so; another name starts empty', () => {
    seed(OLD_DB);
    expect(setup({ ...ANSWERS, database: 'rotreport-new' }).status).toBe(0);
    expect(mine()).toMatchObject({ d1_database_id: '11111111-2222-3333-4444-555555555555', d1_database_name: 'rotreport-new' });
    expect(state().calls).toContain('d1 create rotreport-new --update-config=false');
  });

  it('stopping at the sign-in step keeps every answer, so the next run cannot fall back to the old database', () => {
    seed(OLD_DB);
    const stopped = setup({ ...ANSWERS, database: 'rotreport-new', access_aud: 'not-an-aud' });
    expect(stopped.status).toBe(1);
    expect(mine()).toMatchObject({ hostname: 'rotreport.example.com', d1_database_name: 'rotreport-new', d1_database_id: '11111111-2222-3333-4444-555555555555' });
    // Second run, taking the default at every question it still asks.
    const second = setup(ANSWERS);
    expect(second.status, second.stdout + second.stderr).toBe(0);
    expect(mine()).toMatchObject({ d1_database_name: 'rotreport-new', d1_database_id: '11111111-2222-3333-4444-555555555555' });
    expect(state().calls.filter((c) => c.startsWith('d1 create'))).toHaveLength(1);
  });

  it('a database from an earlier version is only updated after the words "delete old text" are typed', () => {
    seed(OLD_DB);
    const enter = setup(ANSWERS, { STUB_OLD: '1' });
    expect(enter.status).toBe(1);
    expect(enter.stdout).toContain('DELETES FOR GOOD');
    expect(enter.stdout).toContain('export from the "Your data" page first');
    expect(state().calls.filter((c) => /^(d1 migrations|deploy|secret put)/.test(c))).toEqual([]);
    const typed = setup({ ...ANSWERS, delete_old: 'delete old text' }, { STUB_OLD: '1' });
    expect(typed.status, typed.stdout + typed.stderr).toBe(0);
    expect(state().calls.some((c) => c.startsWith('d1 migrations apply'))).toBe(true);
  });

  it('when it cannot look inside a database it did not create, pressing Enter does not go ahead', () => {
    seed(OLD_DB);
    const r = setup(ANSWERS, { STUB_FAIL: 'd1 execute' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('Could not check what this database holds');
    expect(state().calls.filter((c) => /^(d1 migrations|deploy)/.test(c))).toEqual([]);
  });

  it('a dry run on a database that already exists says it would check for old text first', () => {
    seed(OLD_DB);
    const r = setup({ ...ANSWERS, database: 'rotreport' }, {}, ['--dry-run']);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('you are asked to type "delete old text" before anything is changed');
    expect(state().calls.some((c) => /create|migrations apply|^deploy|secret put/.test(c))).toBe(false);
  });

  it('a dry run asks the same questions and changes nothing', () => {
    const r = setup(ANSWERS, {}, ['--dry-run']);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(join(dir, 'deployment.local.json'))).toBe(false);
    expect(state().calls.filter((c) => !/^(whoami|kv namespace list|d1 list)/.test(c))).toEqual([]);
    expect(r.stdout).toContain('would run: wrangler deploy');
  });

  it('stops with the next thing to do when you are not signed in, a value is wrong, or the deploy fails', () => {
    const out = setup(ANSWERS, { STUB_SIGNED_OUT: '1' });
    expect(out.status).toBe(1);
    expect(out.stderr).toContain('npx wrangler login');
    expect(out.stdout).not.toContain('someone'); // account details are not printed
    const bad = setup({ ...ANSWERS, access_aud: 'not-an-aud' });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('64 characters');
    const failed = setup(ANSWERS, { STUB_FAIL: 'deploy' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('The deploy failed');
    expect(state().secrets).toEqual({}); // nothing set on a server that did not go up
  });
});
