// Runs wrangler against YOUR Cloudflare account. The committed wrangler.jsonc holds placeholders; your own hostname
// and ids live in deployment.local.json (gitignored; copy deployment.example.json). This script fills the placeholders
// in, writes wrangler.local.jsonc (gitignored, next to wrangler.jsonc so relative paths still work) and passes your
// arguments to wrangler with that config.
//   npm run deploy                      (= node scripts/cf.mjs deploy)
//   npm run migrate                     (= node scripts/cf.mjs d1 migrations apply DB --remote)
//   npm run cf -- secret put EMAIL_TO   (anything else)
//   node scripts/cf.mjs --print         (write the config and stop)
// Local development and the tests never need this: they use wrangler.jsonc as it is.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Removes // and block comments from JSONC, leaving string contents (such as "https://…") alone. */
export function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return out;
}

const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const RULES = {
  hostname: [HOST, 'a hostname such as rotreport.example.com, with no https:// and no path'],
  access_team_domain: [/^[a-z0-9-]+\.cloudflareaccess\.com$/, 'your Access team domain, such as my-team.cloudflareaccess.com'],
  access_aud: [/^[0-9a-f]{64}$/, "the Access application's AUD tag (64 characters, 0-9 and a-f)"],
  email_from: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'an address on a domain with Email Sending enabled'],
  kv_namespace_id: [/^[0-9a-f]{32}$/, 'the id printed by "wrangler kv namespace create rotreport-oauth"'],
  d1_database_id: [/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 'the database_id printed by "wrangler d1 create"'],
};
const OPTIONAL = {
  d1_database_name: [/^[a-z0-9][a-z0-9_-]{0,62}$/i, 'the name you gave "wrangler d1 create"'],
  r2_backups_bucket: [/^(?:|[a-z0-9][a-z0-9-]{1,61}[a-z0-9])$/, 'your R2 bucket name, or "" to turn weekly backups off'],
  cloudflare_sorter: [/^(?:on|off)$/, '"off" to deploy without Cloudflare\'s built-in sorter, so only your own AI key is ever used; "on" is the default'],
  extension_releases_url: [/^https:\/\/\S+$/, 'the https address of the releases page your extension builds come from'],
  extension_latest: [/^\d+\.\d+\.\d+$/, 'the newest extension version you have released, such as 0.1.17'],
};

/** The committed config with one person's values filled in. Throws a readable message when a value is missing or wrong. */
export function fill(base, mine) {
  const problems = [];
  for (const [k, [re, what]] of Object.entries(RULES)) if (typeof mine[k] !== 'string' || !re.test(mine[k])) problems.push(`  ${k}: ${what}`);
  for (const [k, [re, what]] of Object.entries(OPTIONAL)) if (k in mine && (typeof mine[k] !== 'string' || !re.test(mine[k]))) problems.push(`  ${k}: ${what}`);
  for (const k of Object.keys(mine)) if (!(k in RULES) && !(k in OPTIONAL)) problems.push(`  ${k}: not a setting this file knows`);
  if (problems.length) throw new Error(`deployment.local.json needs fixing:\n${problems.join('\n')}`);
  const c = structuredClone(base);
  c.routes = [{ pattern: mine.hostname, custom_domain: true }];
  c.vars = { ...c.vars, PUBLIC_ORIGIN: `https://${mine.hostname}`, ACCESS_TEAM_DOMAIN: mine.access_team_domain, ACCESS_AUD: mine.access_aud, EMAIL_FROM: mine.email_from };
  if (mine.extension_releases_url) c.vars.EXTENSION_RELEASES_URL = mine.extension_releases_url;
  if (mine.extension_latest) c.vars.EXTENSION_LATEST = mine.extension_latest;
  c.kv_namespaces = c.kv_namespaces.map((n) => (n.binding === 'OAUTH_KV' ? { ...n, id: mine.kv_namespace_id } : n));
  c.d1_databases = c.d1_databases.map((d) => (d.binding === 'DB' ? { ...d, database_id: mine.d1_database_id, database_name: mine.d1_database_name ?? d.database_name } : d));
  // Without the binding the server has no built-in sorter to fall back on: a post your own service fails on waits and is asked for again.
  if (mine.cloudflare_sorter === 'off') delete c.ai;
  if (mine.r2_backups_bucket === '') delete c.r2_buckets;
  else if (mine.r2_backups_bucket) c.r2_buckets = c.r2_buckets.map((b) => (b.binding === 'BACKUPS' ? { ...b, bucket_name: mine.r2_backups_bucket } : b));
  return c;
}

/** Writes wrangler.local.jsonc from wrangler.jsonc and deployment.local.json, and returns its path. */
export function writeLocalConfig(dir = root) {
  const minePath = join(dir, 'deployment.local.json');
  if (!existsSync(minePath)) throw new Error('No deployment.local.json yet. Run "npm run setup", or fill one in by hand (docs/SELF-HOSTING.md, "The same setup by hand").');
  let mine;
  try {
    mine = JSON.parse(readFileSync(minePath, 'utf8'));
  } catch (e) {
    throw new Error(`deployment.local.json is not valid JSON: ${e.message}`);
  }
  const base = JSON.parse(stripComments(readFileSync(join(dir, 'wrangler.jsonc'), 'utf8')));
  const out = join(dir, 'wrangler.local.jsonc');
  writeFileSync(out, `// Generated by scripts/cf.mjs from wrangler.jsonc and deployment.local.json. Edit those, not this.\n${JSON.stringify(fill(base, mine), null, 2)}\n`);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  let config;
  try {
    config = writeLocalConfig();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  if (args[0] === '--print' || !args.length) {
    console.log(`Wrote ${config}`);
    process.exit(0);
  }
  const r = spawnSync(join(root, 'node_modules', '.bin', 'wrangler'), [...args, '--config', config], { cwd: root, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
