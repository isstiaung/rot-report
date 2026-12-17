// Whole-system check on one machine: the REAL server (apps/server, wrangler dev, fresh local D1) + signed site
// definitions published into it + the built extension in Chromium, browsing live Hacker News.
// Run from apps/extension after `npm run build`:  node verify/integration.mjs
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const SERVER_DIR = path.join(REPO, 'apps/server');
const EXT = path.join(REPO, 'apps/extension/.output/chrome-mv3');
const BASE = 'http://localhost:8787';
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'rotreport-itest-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  -- ${extra}` : ''}`);
  if (!cond) failures++;
};
const wrangler = (args) =>
  execFileSync('npx', ['wrangler', ...args, '--persist-to', STATE], { cwd: SERVER_DIR, encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
const sql = (q) => {
  const out = wrangler(['d1', 'execute', 'DB', '--local', '--json', '--command', q]);
  return JSON.parse(out)[0].results;
};

// 1. Fresh local D1 + migrations + signed definitions.
wrangler(['d1', 'migrations', 'apply', 'DB', '--local']);
// Publish a *newer* HN definition than the one bundled in the build (a "site fix without a rebuild"), signed with the
// user's real key, so the extension must fetch, verify and adopt it.
const { buildManifest, publishSql } = await import(path.join(REPO, 'scripts/definitions/lib.mjs'));
const sitesTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rotreport-sites-'));
for (const id of ['hn', 'x', 'instagram']) {
  fs.mkdirSync(path.join(sitesTmp, id));
  const raw = fs.readFileSync(path.join(REPO, 'sites', id, 'site.json'), 'utf8');
  fs.writeFileSync(path.join(sitesTmp, id, 'site.json'), id === 'hn' ? raw.replace(/"version":\s*"(\d{4}\.\d{2}\.\d{2})-\d+"/, '"version": "$1-99"') : raw);
}
// SIGN_WITH=next signs with the standby key instead, proving builds accept it (spec/signing.md, rotation).
const keyName = process.env.SIGN_WITH === 'next' ? 'definitions-signing-next.key' : 'definitions-signing.key';
console.log(`signing with ${keyName}`);
const privatePem = fs.readFileSync(path.join(os.homedir(), '.config/rotreport', keyName), 'utf8');
const built = buildManifest({ sitesDir: sitesTmp, privatePem });
const sqlFile = path.join(sitesTmp, 'publish.sql');
fs.writeFileSync(sqlFile, publishSql(built));
wrangler(['d1', 'execute', 'DB', '--local', '--file', sqlFile]);
check(sql("SELECT COUNT(*) AS n FROM definition")[0].n >= 4, 'signed definitions published into local D1 (manifest + 3 sites)');

// 2. Start the real server.
const dev = spawn('npx', ['wrangler', 'dev', '--port', '8787', '--local-upstream', 'localhost:8787', '--persist-to', STATE], {
  cwd: SERVER_DIR, env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let devLog = '';
dev.stdout.on('data', (d) => (devLog += d));
dev.stderr.on('data', (d) => (devLog += d));
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${BASE}/app`)).status) break; } catch {}
  await sleep(1000);
}

const admin = { 'Content-Type': 'application/json', Origin: BASE };
let ctx;
try {
  const pc = await (await fetch(`${BASE}/api/pairing-codes`, { method: 'POST', headers: admin, body: JSON.stringify({ device_name: 'Integration Chromium' }) })).json();
  check(/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(pc.code ?? ''), 'dashboard issued a pairing code', pc.code);

  // 3. Extension pairs with the real server.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rotreport-profile-'));
  ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: !process.env.HEADED, viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const ext = `chrome-extension://${new URL(sw.url()).host}`;
  const options = await ctx.newPage();
  await options.goto(`${ext}/options.html`);
  await options.waitForSelector('body[data-ready="1"]');
  await options.fill('#serverUrl', BASE);
  await options.fill('#code', pc.code);
  await options.fill('#deviceName', 'Integration Chromium');
  await options.click('#pair');
  await options.waitForFunction(() => /Connected|Not connected/.test(document.querySelector('#pairMsg')?.textContent ?? ''), null, { timeout: 15000 });
  check(/Connected/.test(await options.textContent('#pairMsg')), 'extension paired with the real server', (await options.textContent('#pairMsg')).trim());

  // 4. Signed remote definitions accepted (verified with the real public key).
  let defs = '';
  for (let i = 0; i < 20; i++) {
    await options.reload();
    await options.waitForSelector('body[data-ready="1"]');
    defs = (await options.textContent('#defs')).replace(/\s+/g, ' ');
    if (/-99/.test(defs)) break;
    await sleep(1000);
  }
  const flat = defs.replace(/\s+/g, '');
  check(/hn\d{4}\.\d{2}\.\d{2}-99/.test(flat) && !/-99bundled/.test(flat), 'newer signed HN definition fetched from the server and adopted', defs.slice(0, 200));
  check(/x\d{4}\.\d{2}\.\d{2}-\d+bundled/.test(flat), 'unchanged X definition stays bundled (not newer)');

  // 5. Browse live Hacker News like a person.
  const hn = await ctx.newPage();
  await hn.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await hn.bringToFront();
  for (let i = 0; i < 14; i++) {
    await hn.mouse.move(300 + i * 9, 320);
    await hn.mouse.wheel(0, 220);
    await sleep(900);
  }
  const itemHref = await hn.getAttribute('tr.athing + tr .subline a[href^="item?id="]', 'href').catch(() => null);
  if (itemHref) {
    await hn.click(`a[href="${itemHref}"] >> nth=0`).catch(() => {});
    await hn.waitForLoadState('domcontentloaded');
    for (let i = 0; i < 8; i++) {
      await hn.mouse.move(400, 300 + i * 5);
      await hn.mouse.wheel(0, 300);
      await sleep(900);
    }
  }
  await hn.goto('about:blank'); // pagehide → final heartbeat
  await sleep(1500);
  await options.bringToFront();
  await options.click('#sync');

  // 6. Records landed in the server's D1.
  let visits = [];
  for (let i = 0; i < 30; i++) {
    visits = sql("SELECT domain, surface, arrival, page_type, engaged_ms, source FROM visit");
    if (visits.length >= 2 && sql('SELECT COUNT(*) AS n FROM item')[0].n > 0) break;
    await sleep(1000);
    if (i % 5 === 4) await options.click('#sync').catch(() => {});
  }
  const items = sql("SELECT platform, kind, arrival, COUNT(*) AS n, SUM(dwell_ms) AS dwell FROM item GROUP BY platform, kind, arrival");
  const spans = sql("SELECT kind, COUNT(*) AS n FROM focus_span GROUP BY kind");
  console.log('visits:', JSON.stringify(visits));
  console.log('items:', JSON.stringify(items));
  console.log('focus spans:', JSON.stringify(spans));
  check(visits.some((v) => v.domain === 'news.ycombinator.com' && v.surface === 'hn:front' && v.arrival === 'served'), 'HN front-page visit stored as hn:front / served');
  check(!itemHref || visits.some((v) => v.surface === 'hn:item' && v.arrival === 'chosen'), 'opened thread stored as hn:item / chosen');
  check(visits.every((v) => v.source === 'extension'), 'source = extension');
  check(visits.some((v) => v.engaged_ms > 3000), 'engaged time recorded', visits.map((v) => v.engaged_ms).join(','));
  check(items.some((r) => r.platform === 'hn' && r.kind === 'link' && r.n >= 5), 'HN story items stored (≥ 5 links seen)');
  check(!itemHref || items.some((r) => r.kind === 'comment'), 'HN comments stored');
  check(spans.some((s) => s.kind === 'focused'), 'focused focus spans stored');
  const fts = sql("SELECT COUNT(*) AS n FROM item_fts");
  check(fts[0].n > 0, 'search index populated');
  const dev2 = sql("SELECT name, reported_name, last_used_at FROM machine_token");
  check(dev2.some((d) => d.last_used_at), 'device token marked as used', JSON.stringify(dev2.map((d) => d.name)));
} catch (e) {
  check(false, 'integration run threw', e?.stack ?? String(e));
} finally {
  await ctx?.close().catch(() => {});
  dev.kill('SIGTERM');
  await sleep(500);
  if (failures) console.log(devLog.split('\n').filter((l) => /error|exception/i.test(l)).slice(-15).join('\n'));
  console.log(failures ? `\n${failures} FAILED` : '\nINTEGRATION PASSED');
  process.exit(failures ? 1 : 0);
}
