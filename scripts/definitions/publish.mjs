#!/usr/bin/env node
// Publish signed site definitions into the server's D1 (spec/signing.md). Dry run by default.
//   node scripts/definitions/publish.mjs                       # build + sign, write SQL, print the wrangler command
//   node scripts/definitions/publish.mjs --execute             # run it against the REMOTE D1 (your wrangler login)
//   node scripts/definitions/publish.mjs --execute --local     # run it against the local D1 (wrangler dev)
// Options: --db <name> (default $ROTREPORT_D1_DB or "rotreport"), --key <path>,
//   --config <wrangler config> (default: apps/server/wrangler.local.jsonc for a remote publish, else wrangler.jsonc)
// Tables (created by the server's migrations, not here):
//   definition(name TEXT PRIMARY KEY, body TEXT, sha256 TEXT, updated_at INTEGER)   -- apps/server/migrations
//   rows: '<site id>.json' (exact bytes served) and 'manifest.json'
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_KEY_PATH, REPO, buildManifest, publishSql, readPrivateKey } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const execute = args.includes('--execute');
const local = args.includes('--local');
const db = opt('--db', process.env.ROTREPORT_D1_DB || 'rotreport');
// A remote publish needs your own database id: apps/server/wrangler.local.jsonc, written by `npm run cf -- --print` there.
const configOf = (name) => (existsSync(join(REPO, 'apps/server', name)) ? join(REPO, 'apps/server', name) : undefined);
const config = opt('--config', (local ? undefined : configOf('wrangler.local.jsonc')) ?? configOf('wrangler.jsonc'));

try {
  const built = buildManifest({ privatePem: readPrivateKey(opt('--key', DEFAULT_KEY_PATH)) });
  const dir = join(REPO, 'dist/definitions');
  mkdirSync(dir, { recursive: true });
  const sqlFile = join(dir, 'publish.sql');
  writeFileSync(sqlFile, publishSql(built));
  // The server's own wrangler, at the version its lockfile pins: `npx wrangler` from the repo root would download and run
  // whatever is newest on npm, with your Cloudflare login.
  const wrangler = join(REPO, 'apps/server/node_modules/.bin/wrangler');
  if (execute && !existsSync(wrangler)) throw new Error(`No wrangler at ${wrangler}. Run: (cd apps/server && npm ci)`);
  const cmd = [wrangler, 'd1', 'execute', db, local ? '--local' : '--remote', `--file=${sqlFile}`, ...(config ? ['--config', config] : [])];
  for (const s of built.manifest.sites) console.log(`${s.id.padEnd(12)} ${s.version}  sha256 ${s.sha256.slice(0, 16)}…`);
  console.log(`SQL: ${sqlFile}`);
  if (!execute) {
    console.log(`\nDry run. To publish, run:\n  ${cmd.join(' ')}\nor: node scripts/definitions/publish.mjs --execute${local ? ' --local' : ''}`);
    process.exit(0);
  }
  console.log(`\n> ${cmd.join(' ')}`);
  const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
