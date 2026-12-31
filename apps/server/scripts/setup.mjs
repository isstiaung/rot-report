// Guided first-time setup: creates what the server needs in YOUR Cloudflare account, writes deployment.local.json
// (gitignored), then creates the tables, deploys and sets the two secrets. docs/SELF-HOSTING.md has the same steps by
// hand. Safe to run again: every answer and every created thing is saved as it goes, nothing that exists is created
// again, and secrets that are already set are left alone.
//   npm run setup              (from the repository root or from apps/server)
//   npm run setup -- --dry-run (asks the questions, changes nothing, prints the commands it would run)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { stripComments, writeLocalConfig } from './cf.mjs';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
// The three RR_SETUP_* variables exist for the test (test/setup-script.test.ts): another folder, a stand-in for
// wrangler, and the answers as JSON so nothing is asked.
const root = process.env.RR_SETUP_DIR || here;
const wrangler = process.env.RR_SETUP_WRANGLER || join(here, 'node_modules', '.bin', 'wrangler');
const canned = process.env.RR_SETUP_ANSWERS ? JSON.parse(process.env.RR_SETUP_ANSWERS) : null;
const dryRun = process.argv.includes('--dry-run');

const KV_TITLE = 'rotreport-oauth';
const say = (text = '') => console.log(text);
const step = (n, title) => say(`\n── Step ${n} of 6: ${title}`);
const stop = (text) => {
  console.error(`\n${text}`);
  process.exit(1);
};

/** One question. An empty answer takes the default; an answer that fails the check is asked again. */
async function ask(key, question, { fallback = '', check = () => null } = {}) {
  for (;;) {
    let answer;
    if (canned) answer = String(canned[key] ?? fallback);
    else {
      // A fresh reader per question, closed before any command runs, so wrangler's own prompts get the keyboard.
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      answer = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim() || fallback;
      rl.close();
    }
    const problem = check(answer);
    if (!problem) return answer;
    say(`  ${problem}`);
    if (canned) stop(`The prepared answer for "${key}" was refused.`);
  }
}

/** Runs wrangler where you can see it and answer it. In a dry run, prints the command and does nothing. */
function run(args, { input } = {}) {
  if (dryRun) {
    say(`  would run: wrangler ${args.join(' ')}`);
    return true;
  }
  return spawnSync(wrangler, args, { cwd: root, input, stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'] }).status === 0;
}

/** Runs a wrangler command that only reads, and returns the JSON list it printed, or null if it failed. */
function read(args) {
  const r = spawnSync(wrangler, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const text = r.stdout ?? '';
  const from = text.indexOf('[');
  const to = text.lastIndexOf(']');
  if (r.status !== 0 || from < 0 || to < from) return null;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return null;
  }
}

const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

// ---------------------------------------------------------------------------------------------------------------- start

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) stop(`This needs Node 22.18 or newer; you have ${process.versions.node}.`);
if (!process.env.RR_SETUP_WRANGLER && !existsSync(wrangler)) stop('Install the server\'s packages first:\n  cd apps/server && npm ci');

const minePath = join(root, 'deployment.local.json');
let mine = {};
if (existsSync(minePath)) {
  try {
    mine = JSON.parse(readFileSync(minePath, 'utf8'));
  } catch {
    stop('deployment.local.json is there but is not valid JSON. Fix or delete it, then run setup again.');
  }
}
/** Written after every answer and every created thing, so stopping at any point loses nothing. */
const save = () => {
  if (!dryRun) writeFileSync(minePath, `${JSON.stringify(mine, null, 2)}\n`);
};

say('Rot Report setup');
say('This creates a database and two storage areas in your own Cloudflare account, and puts your server online at an');
say('address of yours. Nothing is sent to this project. You can stop with Ctrl-C and run it again: it picks up where it was.');
if (dryRun) say('\nDRY RUN: nothing will be created or changed.');

step(1, 'Cloudflare sign-in');
// Plain "whoami" reports success even when nobody is signed in; the JSON form does not. Its output (your account
// details) is not shown.
if (spawnSync(wrangler, ['whoami', '--json'], { cwd: root, stdio: ['ignore', 'ignore', 'ignore'] }).status !== 0) {
  stop('You are not signed in to Cloudflare here. Run this, then run setup again:\n  npx wrangler login');
}
say('Signed in.');

step(2, 'Your address');
say('Pick an address on a domain that is in your Cloudflare account, for example rotreport.yourdomain.com.');
const hostBefore = mine.hostname;
mine.hostname = await ask('hostname', 'Address for your server (no https://)', {
  fallback: mine.hostname,
  check: (v) => (HOST.test(v) ? null : 'That does not look like an address such as rotreport.yourdomain.com.'),
});
// The sender address is made from your address: if you correct the address on a later run, the sender follows it.
if (!mine.email_from || mine.email_from === `weekly@${hostBefore}`) mine.email_from = `weekly@${mine.hostname}`;
save();
const email = await ask('email', 'Your email (you sign in with it, and the weekly email goes to it)', {
  check: (v) => (EMAIL.test(v) ? null : 'That does not look like an email address.'),
});

step(3, 'Storage in your Cloudflare account');
if (!mine.kv_namespace_id) {
  const find = () => (read(['kv', 'namespace', 'list']) ?? []).find((n) => n.title === KV_TITLE || String(n.title).endsWith(`-${KV_TITLE}`));
  let kv = find();
  if (!kv) {
    say('Creating a small key-value store (it holds the sign-ins of apps you connect, such as Claude).');
    if (!run(['kv', 'namespace', 'create', KV_TITLE, '--update-config=false'])) stop('Could not create the key-value store. The message above says why.');
    kv = dryRun ? { id: '0'.repeat(32) } : find();
  } else say(`Found the key-value store "${kv.title}": using it.`);
  if (!kv) stop('The key-value store was created, but its id could not be read. Run "npx wrangler kv namespace list", copy the id of "rotreport-oauth" into deployment.local.json as kv_namespace_id (docs/SELF-HOSTING.md, "The same setup by hand"), and run setup again.');
  mine.kv_namespace_id = kv.id;
  save();
} else say('Key-value store: already set.');

/** Made in this run, so certainly empty. */
let newDatabase = false;
if (!mine.d1_database_id) {
  const all = read(['d1', 'list', '--json']) ?? [];
  let name = mine.d1_database_name ?? 'rotreport';
  let db = all.find((d) => d.name === name);
  // A name saved by an earlier run of setup was already your choice: it is not asked about again.
  if (db && !mine.d1_database_name) {
    const other = await ask('database', `You already have a database called "${name}". Press Enter to use it, or type a new name to start with an empty one`, {
      fallback: name,
      check: (v) =>
        !NAME.test(v)
          ? 'Use lower-case letters, numbers and dashes.'
          : v !== name && all.some((d) => d.name === v)
            ? `You already have a database called "${v}" too. Type a name that is not in use, or press Enter to use "${name}".`
            : null,
    });
    if (other !== name) (name = other), (db = all.find((d) => d.name === name));
  }
  // The name is saved before anything is created: a run that stops here comes back to the same choice.
  mine.d1_database_name = name;
  save();
  if (!db) {
    say(`Creating the database "${name}".`);
    if (!run(['d1', 'create', name, '--update-config=false'])) stop('Could not create the database. The message above says why.');
    db = dryRun ? { uuid: '00000000-0000-0000-0000-000000000000' } : (read(['d1', 'list', '--json']) ?? []).find((d) => d.name === name);
    newDatabase = true;
  }
  if (!db) stop(`The database was created, but its id could not be read. Run "npx wrangler d1 list", copy the id of "${name}" into deployment.local.json as d1_database_id (docs/SELF-HOSTING.md, "The same setup by hand"), and run setup again.`);
  mine.d1_database_id = db.uuid;
  save();
} else say(`Database: already set (${mine.d1_database_name ?? 'rotreport'}).`);

if (mine.r2_backups_bucket !== '') {
  const bucket = mine.r2_backups_bucket ?? 'rotreport-backups';
  say(`Creating the bucket "${bucket}" for the weekly backups (a message that it already exists is fine).`);
  if (!run(['r2', 'bucket', 'create', bucket, '--update-config=false'])) {
    say('  That did not work. If R2 has never been switched on in this account, open the Cloudflare dashboard, choose');
    say('  "R2 Object Storage" once, and run setup again. If the message says the bucket already exists, carry on.');
    const go = await ask('bucket_ok', 'Carry on? (yes/no)', { fallback: 'yes' });
    if (!/^y/i.test(go)) stop('Stopped. Run setup again when R2 is switched on.');
  }
}

step(4, 'The sign-in page (in the Cloudflare dashboard, about three minutes)');
if (!mine.access_team_domain || !mine.access_aud) {
  say('Your dashboard is private: Cloudflare Access asks for your email before anyone gets in. Set it up once:');
  say('  1. Open https://one.dash.cloudflare.com (if it asks for a team name, pick any; the free plan is enough).');
  say('  2. Access → Applications → Add an application → Self-hosted.');
  say(`  3. Give it three addresses, all on ${mine.hostname}, with the paths:  app   api   authorize`);
  say(`  4. Add a policy: Allow, Include → Emails → ${email}`);
  say('  5. Save, then open the application again and find its "Application Audience (AUD) Tag".');
  say('You can stop here with Ctrl-C and come back: what you answered so far is saved.');
  mine.access_aud = await ask('access_aud', 'Paste the AUD tag (64 letters and numbers)', {
    fallback: mine.access_aud,
    check: (v) => (/^[0-9a-f]{64}$/.test(v) ? null : 'The AUD tag is 64 characters long, using 0-9 and a-f.'),
  });
  save();
  say('Your team domain is under Settings → Custom Pages (or Team domain): it looks like my-team.cloudflareaccess.com');
  mine.access_team_domain = await ask('access_team_domain', 'Your team domain', {
    fallback: mine.access_team_domain,
    check: (v) => (/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(v) ? null : 'It should look like my-team.cloudflareaccess.com'),
  });
  save();
} else say('Sign-in page: already set.');

if (dryRun) say(`\n  would write ${minePath}`);
let config = join(root, 'wrangler.local.jsonc');
if (!dryRun) {
  try {
    config = writeLocalConfig(root);
  } catch (e) {
    stop(e.message);
  }
}

step(5, 'Putting your server online');
say(`This creates or updates the tables in your database and puts the server online at https://${mine.hostname}.`);
// A database from before 0.2.0 still has a column for the words of posts. Updating its tables deletes that for good.
if (dryRun && !newDatabase) say('  would look whether a version before 0.2.0 filled this database; if one did, you are asked to type "delete old text" before anything is changed.');
const old = newDatabase || dryRun ? [] : read(['d1', 'execute', 'DB', '--remote', '--json', '--config', config, '--command', "SELECT name FROM pragma_table_info('item') WHERE name = 'text'"]);
if (old && JSON.stringify(old).includes('"text"')) {
  say('\nThis database was filled by a version before 0.2.0. Updating its tables DELETES FOR GOOD the stored words of');
  say('posts and every saved post with its note. Your visits, posts seen, categories and settings are kept.');
  say('If you want a copy of your saved posts, stop now and export from the "Your data" page first: afterwards it is too late.');
  const typed = await ask('delete_old', 'To go ahead, type: delete old text');
  if (typed.trim().toLowerCase() !== 'delete old text') stop('Stopped before changing anything online. Your answers are saved; run setup again when you are ready.');
} else {
  // Could not look inside a database that this run did not create: do not assume it is empty.
  const unsure = old === null;
  if (unsure) say('Could not check what this database holds. If a version before 0.2.0 filled it, updating deletes its stored post text and saved posts for good.');
  if (!/^y/i.test(await ask('go', 'Go ahead? (yes/no)', { fallback: unsure ? 'no' : 'yes' }))) stop('Stopped before changing anything online. Your answers are saved; run setup again when you are ready.');
}

say('\nEmail for the weekly summary:');
if (!run(['email', 'sending', 'enable', mine.hostname])) say('  Email could not be switched on now. Everything else works without it; SELF-HOSTING.md, "If something goes wrong", says how to do it later.');
say('\nCreating the tables:');
if (!run(['d1', 'migrations', 'apply', 'DB', '--remote', '--config', config])) stop('The tables could not be created. The message above says why. Run setup again afterwards.');
say('\nDeploying:');
if (!run(['deploy', '--config', config])) stop('The deploy failed. The message above says why. Run setup again afterwards.');
say('\nWho may sign in, and where the weekly email goes:');
// Secrets that are already set are left as they are: the list of people allowed in may hold more than one email.
const listed = dryRun ? [] : read(['secret', 'list', '--config', config]);
const have = new Set((listed ?? []).map((s) => s.name));
for (const name of ['ALLOWED_EMAILS', 'EMAIL_TO']) {
  // Could not look: a secret that may already hold several emails is not replaced on a guess.
  if (listed === null) say(`  ${name}: could not check whether it is already set, so it was not changed. If this is your first setup, run this from apps/server and type your email when asked:\n    npm run cf -- secret put ${name}`);
  else if (have.has(name)) say(`  ${name}: already set, left as it is. To change it, from apps/server: npm run cf -- secret put ${name}`);
  else if (!run(['secret', 'put', name, '--config', config], { input: `${email}\n` })) stop(`Could not set ${name}. Run this from apps/server and type your email when asked:\n  npm run cf -- secret put ${name}`);
}

step(6, 'Done');
const base = JSON.parse(stripComments(readFileSync(join(root, 'wrangler.jsonc'), 'utf8')));
const releases = mine.extension_releases_url ?? base.vars?.EXTENSION_RELEASES_URL ?? 'this project\'s releases page on GitHub';
say(`Your server is at https://${mine.hostname}/app  (a new address can take a few minutes to start answering).`);
say('\nWhat is left, about five minutes:');
say(`  1. Open https://${mine.hostname}/app, sign in with your email, and set your time zone under Settings.`);
say(`  2. Get the extension: download the newest zip from ${releases}`);
say('     Unzip it into a folder you will keep. In your browser open brave://extensions (or chrome://extensions),');
say('     switch on "Developer mode", press "Load unpacked" and choose that folder.');
say('  3. On the dashboard open Devices and press "Pair this browser". The extension opens its settings with your');
say('     address and a code filled in: press Connect.');
say('\nBrowse as usual. Your first numbers show up on the dashboard within a minute or two.');
