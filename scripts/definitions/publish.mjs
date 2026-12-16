#!/usr/bin/env node
// Publish signed site definitions into the server's D1 (spec/signing.md). Dry run by default.
//   node scripts/definitions/publish.mjs                       # build + sign, write SQL, print the wrangler command
//   node scripts/definitions/publish.mjs --execute             # run it against the REMOTE D1 (your wrangler login)
//   node scripts/definitions/publish.mjs --execute --local     # run it against the local D1 (wrangler dev)
// Options: --db <name> (default $ROTREPORT_D1_DB or "rotreport"), --config <wrangler config>, --key <path>
// Tables (created by the server's migrations, not here):
//   definition(id TEXT PRIMARY KEY, version TEXT, sha256 TEXT, min_core TEXT, body TEXT, updated_at INTEGER)
//   definition_manifest(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT, updated_at INTEGER)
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
const config = opt('--config', existsSync(join(REPO, 'apps/server/wrangler.jsonc')) ? join(REPO, 'apps/server/wrangler.jsonc') : undefined);

try {
  const built = buildManifest({ privatePem: readPrivateKey(opt('--key', DEFAULT_KEY_PATH)) });
  const dir = join(REPO, 'dist/definitions');
  mkdirSync(dir, { recursive: true });
  const sqlFile = join(dir, 'publish.sql');
  writeFileSync(sqlFile, publishSql(built));
  const cmd = ['wrangler', 'd1', 'execute', db, local ? '--local' : '--remote', `--file=${sqlFile}`, ...(config ? ['--config', config] : [])];
  for (const s of built.manifest.sites) console.log(`${s.id.padEnd(12)} ${s.version}  sha256 ${s.sha256.slice(0, 16)}…`);
  console.log(`SQL: ${sqlFile}`);
  if (!execute) {
    console.log(`\nDry run. To publish, run:\n  npx ${cmd.join(' ')}\nor: node scripts/definitions/publish.mjs --execute${local ? ' --local' : ''}`);
    process.exit(0);
  }
  console.log(`\n> npx ${cmd.join(' ')}`);
  const r = spawnSync('npx', cmd, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
