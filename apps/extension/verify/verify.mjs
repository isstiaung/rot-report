// End-to-end check: loads the built extension into Chromium (new headless) against a local mock
// server, pairs through the options page, browses Hacker News, and checks what arrives.
// Usage (from apps/extension): npm run build && node verify/verify.mjs      (npm run verify does both)
// Env: HEADED=1 to watch it.
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAIR_CODE, startMockServer } from './mock-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '../.output/chrome-mv3');
const out = path.resolve(here, 'out');
const profile = path.resolve(here, '.profile');
const EXPECTED_ID = 'nhcejipnkmlobheepoiljoggjffamkjp';
// A stand-in for Quiet Feed: an empty extension with Quiet Feed's public manifest key, so it gets Quiet Feed's id
// (fgiehgdneefdcgabpdmoapggegmmoimm), the only sender Rot Report accepts saves from (lib/bookmarks.ts).
const QF_ID = 'fgiehgdneefdcgabpdmoapggegmmoimm';
const QF_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtjIjxX9aL+ueNJ5/kq4goR3VK9wn+bfxEM3j/CL42eUARoCCwpDOlDDWYjy6hB4SNWqpMHjKf3Kpwd/UL+RdPfJlnfWsWG4Me9TjNR+U1tnF5IF5sH4qn9cVyADtyXYZxBb6VZifjlObP8mCtp/cPLSsioJmyB+IJBpUOBPivSBhjKNcKVV3VWYU6O2m7XRAsaTpMVdb9tmuh8tzTrts/GuPVB+Uq17YvsjdtnLV2JjGup0FSltS/AV+1ShPMCDNDYLs4cac7xeEKMYA3czZlg6lZwkFpkAi/TY9zTuQhgvYGeUPSAsrReT0AcfDCathV7DgPu/nPpeUyLBtbQ8D3wIDAQAB';
const qfStub = path.resolve(here, 'out', 'quiet-feed-stub');
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

if (!fs.existsSync(path.join(ext, 'manifest.json'))) {
  console.error(`No build at ${ext}. Run npm run build first.`);
  process.exit(2);
}
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(qfStub, { recursive: true });
fs.writeFileSync(path.join(qfStub, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Quiet Feed stand-in', version: '0.0.1', key: QF_KEY, background: { service_worker: 'sw.js' } }));
fs.writeFileSync(path.join(qfStub, 'sw.js'), '// sends saves from verify.mjs\n');
const xFixture = fs.readFileSync(path.resolve(here, '../../../sites/x/fixtures/desktop-home-2026-12.html'), 'utf8');

const checks = [];
const check = (name, ok, detail = '', soft = false) => {
  checks.push({ name, ok: !!ok, detail: String(detail), soft });
  console.log(`${ok ? 'PASS' : soft ? 'WARN' : 'FAIL'}  ${name}${detail !== '' ? `  -- ${detail}` : ''}`);
};
const soft = (name, ok, detail = '') => check(name, ok, detail, true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 20000, step = 250) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

const server = await startMockServer();
console.log(`mock server ${server.url}`);
// Some other website (a login page, a blog): answers HTML to everything, like a wrong address would.
const notRr = http.createServer((_req, res) => {
  res.writeHead(404, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>Not found</title><h1>Not found</h1>');
});
await new Promise((r) => notRr.listen(0, '127.0.0.1', r));
const notRrUrl = `http://127.0.0.1:${notRr.address().port}`;
/** Count of records waiting in the extension's upload buffer (IndexedDB), read from an extension page. */
const bufferCount = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open('rotreport');
        r.onsuccess = () => {
          const c = r.result.transaction('buffer').objectStore('buffer').count();
          c.onsuccess = () => resolve(c.result);
          c.onerror = () => reject(c.error);
        };
        r.onerror = () => reject(r.error);
      }),
  );
const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', // full Chromium in new headless mode; headless-shell can't load extensions
  headless: !process.env.HEADED,
  viewport: { width: 1200, height: 900 },
  args: [`--disable-extensions-except=${ext},${qfStub}`, `--load-extension=${ext},${qfStub}`],
});

try {
  const swFor = async (extId) =>
    ctx.serviceWorkers().find((w) => new URL(w.url()).host === extId) ??
    ctx.waitForEvent('serviceworker', { predicate: (w) => new URL(w.url()).host === extId, timeout: 15000 });
  const sw = await swFor(EXPECTED_ID);
  const id = new URL(sw.url()).host;
  check('service worker running', !!sw, sw.url());
  check('extension id pinned by manifest key', id === EXPECTED_ID, id);
  const base = `chrome-extension://${id}`;
  const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  check('manifest: permissions are the documented set', JSON.stringify([...manifest.permissions].sort()) === JSON.stringify(['alarms', 'idle', 'scripting', 'storage', 'tabs', 'webNavigation']), manifest.permissions);
  check('manifest: no downloads, host <all_urls>, version matches package.json', !manifest.permissions.includes('downloads') && manifest.host_permissions?.[0] === '<all_urls>' && manifest.version === JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);

  // 1. Popup before pairing.
  const popup0 = await ctx.newPage();
  await popup0.goto(`${base}/popup.html`);
  await popup0.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
  check('popup (unpaired) shows the connect prompt', await popup0.isVisible('#unpaired'));
  await popup0.close();

  // 2. Pair through the options page.
  let options = await ctx.newPage();
  await options.goto(`${base}/options.html`);
  await options.waitForSelector('body[data-ready="1"]');
  const pairResult = async () => {
    await options.click('#pair');
    await options.waitForFunction(() => /Connected|Not connected/.test(document.querySelector('#pairMsg')?.textContent ?? ''), null, { timeout: 15000 });
    const m = await options.textContent('#pairMsg');
    await options.evaluate(() => (document.querySelector('#pairMsg').textContent = ''));
    return m;
  };
  // A wrong address (some other site) gets a plain answer, not "HTTP 404".
  await options.fill('#serverUrl', `${notRrUrl}/app`);
  await options.fill('#code', 'abcde12345');
  const wrongMsg = await pairResult();
  check('pairing with an address that isn’t a Rot Report server says so plainly', /isn’t a Rot Report server/.test(wrongMsg), wrongMsg);
  // Pasting the dashboard link (what people naturally copy) pairs with the server itself.
  await options.fill('#serverUrl', `${server.url}/app/devices`);
  await options.fill('#code', 'abcde12345'); // lower case, no dash: accepted
  await options.fill('#deviceName', 'Playwright Chromium');
  const pairMsg = await pairResult();
  check('pairing via POST /pair, with the dashboard link pasted as the server URL', /Connected as Playwright Chromium/.test(pairMsg), pairMsg);
  check('the dashboard link was reduced to the server origin', !server.state.calls.some((c) => c.path.startsWith('/app/')), server.state.calls.map((c) => c.path).join(' '));
  const store = await options.evaluate(() => chrome.storage.local.get(null));
  check('token stored in storage.local', store.config?.token?.startsWith('idt_') && store.config.serverUrl === server.url);
  check('device id is a ULID', ULID.test(store.deviceId ?? ''), store.deviceId);
  check('capabilities: full mode on desktop Chromium', store.capabilities?.mode === 'full', JSON.stringify(store.capabilities));
  await until(() => server.state.calls.some((c) => c.path === '/settings'), 10000);
  const settingsCall = server.state.calls.find((c) => c.path === '/settings');
  check('GET /settings with the bearer token after pairing', settingsCall?.auth === `Bearer ${store.config.token}`);
  await options.reload();
  await options.waitForSelector('body[data-ready="1"]');
  const defsMeta = await options.textContent('#defsMeta');
  const manifestFetched = server.state.calls.some((c) => c.path === '/definitions/manifest.json');
  if (/no definitions public key/.test(defsMeta)) check('definitions: build has the placeholder key, so remote updates are off and said so', !manifestFetched, defsMeta);
  else check('definitions: manifest fetched, failure reported, bundled kept', manifestFetched && /manifest/.test(defsMeta), defsMeta);
  const defsTable = await options.textContent('#defs');
  check('options: definitions listed with their source (bundled fallback)', /hn/.test(defsTable) && /bundled/.test(defsTable), defsTable.replace(/\s+/g, ' ').trim());
  check('options: exclusions from settings shown', /example\.org/.test(await options.textContent('#exExtra')));

  // 3. Browse Hacker News.
  const hn = await ctx.newPage();
  await hn.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await hn.bringToFront();
  await sleep(500);
  for (let i = 0; i < 10; i++) {
    await hn.mouse.move(300 + i * 10, 300);
    await hn.mouse.wheel(0, 250);
    await sleep(900);
  }
  // Click a story title that leaves HN: the new page should inherit the item's arrival
  // (hn:front is a served surface), not just "chosen" from a link transition.
  let openedHost = null;
  // Prefer a destination that reliably loads headless; any https story otherwise.
  const hrefs = await hn.$$eval('tr.athing .titleline > a[href^="https://"]', (as) => as.map((a) => a.getAttribute('href'))).catch(() => []);
  const reliable = /(^|\.)(github\.com|wikipedia\.org|arxiv\.org|substack\.com|medium\.com|nytimes\.com|bbc\.co\.uk|theguardian\.com|arstechnica\.com|theverge\.com|wired\.com|bloomberg\.com|reuters\.com|apnews\.com|quantamagazine\.org|lwn\.net|nature\.com)$/;
  const storyHref = hrefs.find((h) => reliable.test(new URL(h).hostname)) ?? hrefs[0] ?? null;
  if (storyHref) {
    openedHost = new URL(storyHref).hostname.replace(/^www\./, '');
    await hn.click(`tr.athing .titleline > a[href="${storyHref}"]`, { noWaitAfter: true }).catch(() => {});
    await hn.waitForURL((u) => !u.hostname.endsWith('ycombinator.com'), { timeout: 20000, waitUntil: 'domcontentloaded' }).catch(() => {});
    for (let i = 0; i < 6; i++) {
      await hn.mouse.move(500, 300 + i * 7).catch(() => {});
      await hn.mouse.wheel(0, 200).catch(() => {});
      await sleep(800);
    }
    await hn.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(1500);
  }
  // Same-tab navigation to a story's comments page (an SPA-less site: a new page load).
  const itemHref = await hn.getAttribute('tr.athing + tr .subline a[href^="item?id="]', 'href').catch(() => null);
  if (itemHref) {
    await hn.click(`a[href="${itemHref}"] >> nth=0`).catch(() => {});
    await hn.waitForLoadState('domcontentloaded');
    for (let i = 0; i < 5; i++) {
      await hn.mouse.move(400, 300 + i * 5);
      await hn.mouse.wheel(0, 200);
      await sleep(800);
    }
  }
  // Leave for an excluded host (extra_hosts from the mock's settings) in the same tab: pagehide ends
  // the comments visit, and nothing may be recorded on example.org.
  await hn.goto('https://example.org/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await hn.mouse.wheel(0, 100).catch(() => {});
  await sleep(1500);
  await options.bringToFront();
  await options.click('#sync');
  await options.waitForFunction(() => /Uploaded|Nothing|Not synced/.test(document.querySelector('#syncMsg')?.textContent ?? ''), null, { timeout: 20000 });
  const syncMsg = await options.textContent('#syncMsg');
  check('Sync now from the options page', /Uploaded|Nothing waiting/.test(syncMsg), syncMsg);
  await until(() => [...server.state.records.values()].some((r) => r.type === 'visit' && r.url.includes('/item')), 15000);
  check('uploaded without a click too (activity-triggered sync)', server.state.batches >= 1, `${server.state.batches} batches`);

  const recs = [...server.state.records.values()];
  fs.writeFileSync(path.join(out, 'records.json'), JSON.stringify(recs, null, 2));
  const visits = recs.filter((r) => r.type === 'visit');
  const items = recs.filter((r) => r.type === 'item');
  const spans = recs.filter((r) => r.type === 'focus_span');
  console.log(`received: ${visits.length} visits, ${items.length} items, ${spans.length} focus spans in ${server.state.batches} batches`);
  const hnVisits = visits.filter((v) => v.domain === 'news.ycombinator.com');
  const front = hnVisits.find((v) => new URL(v.url).pathname === '/');
  check('visit record for the HN front page', !!front, front ? `${front.url} surface=${front.surface} arrival=${front.arrival}` : JSON.stringify(visits.map((v) => v.url)));
  if (front) {
    check('visit: common fields', front.schema_version === 1 && ULID.test(front.id) && front.device_id === store.deviceId && front.source === 'extension' && typeof front.tz === 'string' && Number.isInteger(front.utc_offset_min) && /^\d+\.\d+\.\d+$/.test(front.collector_version), JSON.stringify({ v: front.collector_version, tz: front.tz }));
    check('visit: url normalized (no query/fragment)', !/[?#]/.test(front.url), front.url);
    check('visit: engaged time recorded', front.engaged_ms > 0 && front.engaged_ms <= front.open_ms + 1000, `engaged ${front.engaged_ms} ms of ${front.open_ms} open`);
    check('visit: timestamps sane', front.started_at <= front.last_heartbeat_at && Math.abs(Date.now() - front.started_at) < 10 * 60_000);
    check('visit: page_type and arrival set', !!front.page_type && ['chosen', 'served', 'unknown', 'redirect_blocked'].includes(front.arrival), `${front.page_type} / ${front.arrival}`);
    check('visit: title within 300 chars', typeof front.title === 'string' && front.title.length <= 300, front.title);
  }
  const hnItems = items.filter((i) => i.platform === 'hn');
  check('item records from the HN adapter', hnItems.length >= 5, `${hnItems.length} items`);
  const it0 = hnItems[0];
  if (it0) {
    const visitIds = new Set(visits.map((v) => v.id));
    check('items: link to a received visit', hnItems.every((i) => visitIds.has(i.visit_id)));
    check('items: ids, kinds and dwell look right', hnItems.every((i) => /^\d+$/.test(i.platform_item_id) && typeof i.kind === 'string' && i.dwell_ms >= 0 && i.max_visible_pct <= 100 && ULID.test(i.id)), JSON.stringify({ kind: it0.kind, dwell: it0.dwell_ms, vis: it0.max_visible_pct, author: it0.author }));
    check('items: some were seen ≥ 1 s', hnItems.some((i) => i.dwell_ms >= 1000), Math.max(...hnItems.map((i) => i.dwell_ms)));
    check('items: text within the 4,000-char cap', hnItems.every((i) => !i.text || i.text.length <= 4000));
  }
  const commentsVisit = itemHref && hnVisits.find((v) => new URL(v.url).pathname === '/item');
  if (itemHref) {
    check('second page load recorded as its own visit (keeps id= via keep_params)', !!commentsVisit, commentsVisit?.url ?? hnVisits.map((v) => v.url).join(', '));
    soft('comments page arrival from the link click (transition hint)', commentsVisit && commentsVisit.arrival !== 'unknown', commentsVisit?.arrival);
  }
  if (openedHost) {
    const opened = visits.find((v) => v.domain === openedHost || v.domain.endsWith(`.${openedHost}`));
    soft('page opened from a front-page item inherits its arrival (served)', opened?.arrival === 'served', opened ? `${opened.url} arrival=${opened.arrival}` : `no visit for ${openedHost} (excluded or did not load)`);
  }
  check('excluded host (example.org from settings) recorded nothing', !visits.some((v) => v.domain === 'example.org'));
  check('no records for the mock server or extension pages', !visits.some((v) => /127\.0\.0\.1|chrome-extension/.test(v.url)));
  soft('focus spans arrive once closed', spans.length > 0, `${spans.length} spans`);

  // 4. Popup after browsing: local rollup for this device, tag the current source.
  await hn.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await hn.bringToFront();
  await sleep(300);
  let popup = await ctx.newPage();
  await popup.goto(`${base}/popup.html`);
  await popup.waitForSelector('body[data-ready="1"]', { timeout: 10000 });
  const engaged = await popup.textContent('#engaged');
  const pages = Number(await popup.textContent('#visits'));
  check('popup renders today for this device', pages >= 1 && engaged !== '—', `engaged ${engaged}, pages ${pages}, checks ${await popup.textContent('#checks')}`);
  check('popup: top sources include HN', /news\.ycombinator\.com/.test(await popup.textContent('#topDomains')));
  check('popup: says a newer release exists (server reports 9.9.9) and how to update safely', (await popup.isVisible('#update')) && (await popup.textContent('#updateVersion')) === '9.9.9' && /Removing it loses the pairing/.test(await popup.textContent('#update')));
  // The label's "Feed posts seen" and "Hidden by Quiet Feed" rows (the old "Feed items: n seen" line before the new look).
  check('popup: feed posts row', /^[\d,]+$/.test(await popup.textContent('#seen')) && /^[\d,]+$/.test(await popup.textContent('#hidden')), `seen ${await popup.textContent('#seen')}, hidden ${await popup.textContent('#hidden')}`);
  const target = await popup.textContent('#tagTarget');
  check('popup: tag target is the last web page', target === 'news.ycombinator.com', target);
  await popup.click('#tagValued');
  await until(() => server.state.tags.length > 0, 5000);
  check('POST /tags from the popup', server.state.tags[0]?.target === 'news.ycombinator.com' && server.state.tags[0]?.valued === true && server.state.tags[0]?.target_type === 'domain', JSON.stringify(server.state.tags[0]));
  await popup.waitForFunction(() => document.querySelector('#tagValued')?.getAttribute('aria-pressed') === 'true', null, { timeout: 5000 }).catch(() => {});
  check('popup remembers the tag locally', (await popup.getAttribute('#tagValued', 'aria-pressed')) === 'true');
  await popup.click('#tabWeek');
  check('popup: week view', (await popup.getAttribute('#tabWeek', 'aria-pressed')) === 'true');
  await popup.screenshot({ path: path.join(out, 'popup.png'), fullPage: true });
  const phone = await ctx.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(`${base}/popup.html`);
  await phone.waitForSelector('body[data-ready="1"]');
  await phone.screenshot({ path: path.join(out, 'popup-phone.png'), fullPage: true });
  await phone.goto(`${base}/options.html`);
  await phone.waitForSelector('body[data-ready="1"]');
  await phone.screenshot({ path: path.join(out, 'options-phone.png'), fullPage: true });
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  check('options page fits a 390 px phone screen', !overflow);
  await phone.close();

  // 4b. Content-script-only fallback (PRD §14), forced from the options page: records still flow.
  await options.bringToFront();
  // The switch sits under Advanced, which is folded by default.
  await options.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  await options.check('#forceContentOnly');
  await until(async () => (await options.evaluate(() => chrome.storage.local.get('capabilities'))).capabilities?.mode === 'content-only', 5000);
  await options.waitForFunction(() => /From the page only/.test(document.querySelector('#sMode')?.textContent ?? ''), null, { timeout: 5000 }).catch(() => {});
  check('options shows content-script-only mode when switched on', /From the page only/.test(await options.textContent('#sMode')));
  const before = server.state.batches;
  const fb = await ctx.newPage();
  await fb.goto('https://news.ycombinator.com/newest', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await fb.bringToFront();
  for (let i = 0; i < 6; i++) {
    await fb.mouse.move(300, 300 + i * 9);
    await fb.mouse.wheel(0, 250);
    await sleep(800);
  }
  await fb.goto('https://example.org/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  // No "Sync now" here: the upload must be triggered by the page activity itself.
  const fbVisit = await until(() => [...server.state.records.values()].find((r) => r.type === 'visit' && r.url.endsWith('/newest')), 20000);
  check('content-only mode: visit + items uploaded after page activity (no alarm, no click)', fbVisit && fbVisit.engaged_ms > 0 && server.state.batches > before, fbVisit ? `engaged ${fbVisit.engaged_ms} ms, arrival ${fbVisit.arrival}` : 'no visit');
  await fb.close();
  await options.uncheck('#forceContentOnly');
  await until(async () => (await options.evaluate(() => chrome.storage.local.get('capabilities'))).capabilities?.mode === 'full', 5000);

  // 4c. After an update, open tabs get a fresh content script (lib/reinject.ts via onInstalled). The test
  // browser can't reload a command-line-loaded extension, so the worker's re-inject runs directly.
  await hn.goto('https://news.ycombinator.com/ask', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(1500);
  const hnTabs = await sw.evaluate(() => chrome.tabs.query({ url: 'https://news.ycombinator.com/*' }).then((t) => t.map((x) => x.id)));
  // The page itself sends WXT's "script started" event, as any site could: the content script must carry on
  // (lib/context.ts). The checks below see that it still answers the ping, and that its visit goes on being measured.
  const forgedAt = Date.now();
  await hn.evaluate((name) => document.dispatchEvent(new CustomEvent(name, { detail: { contentScriptName: 'content', messageId: 'from-the-page' } })), `${id}:content:wxt:content-script-started`);
  await hn.bringToFront();
  for (let i = 0; i < 3; i++) {
    await hn.mouse.move(280 + i * 13, 300);
    await sleep(700);
  }
  const r1 = await sw.evaluate(() => globalThis.__rotreportReinject(false));
  check('re-inject skips tabs whose content script is live (ping answered)', r1 && hnTabs.every((id) => r1.skipped.includes(id)) && !r1.injected.some((id) => hnTabs.includes(id)), JSON.stringify(r1));
  const injectAt = Date.now();
  const r2 = await sw.evaluate(() => globalThis.__rotreportReinject(true));
  check('re-inject puts the built content script into open web tabs (scripting permission, file path)', r2 && hnTabs.every((id) => r2.injected.includes(id)), JSON.stringify(r2));
  await sleep(1500);
  await hn.bringToFront();
  for (let i = 0; i < 6; i++) {
    await hn.mouse.move(300 + i * 11, 320);
    await hn.mouse.wheel(0, 200);
    await sleep(800);
  }
  await hn.goto('https://example.org/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await sleep(1000);
  await options.bringToFront();
  await options.click('#sync');
  const askVisit = await until(() => {
    const v = [...server.state.records.values()].filter((r) => r.type === 'visit' && new URL(r.url).pathname === '/ask' && r.started_at >= injectAt - 500);
    return v.length ? v : null;
  }, 15000);
  check('the re-injected content script measures the already-open page', askVisit?.some((v) => v.engaged_ms > 0), askVisit ? askVisit.map((v) => `engaged ${v.engaged_ms}`).join(', ') : 'no /ask visit after re-inject');
  const askBefore = [...server.state.records.values()].filter((r) => r.type === 'visit' && new URL(r.url).pathname === '/ask' && r.started_at < injectAt - 500);
  const ends = askBefore.map((v) => `ended ${v.ended_at - forgedAt} ms after the page's event, ${v.ended_at - injectAt} ms after the re-inject`).join('; ') || 'no /ask visit from before the re-inject';
  check('a page sending WXT’s "script started" event does not stop its own measurement', askBefore.some((v) => v.ended_at >= forgedAt + 1500), ends);
  check('the copy already in the page steps aside for the re-injected one (one collector per page)', askBefore.length > 0 && askBefore.every((v) => v.ended_at && v.ended_at <= injectAt + 3000), ends);

  // 4d. Bookmarks: Quiet Feed's Save, sent straight to this extension, is recorded on the post and answered ok.
  await ctx.route('https://x.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: xFixture }));
  const xp = await ctx.newPage();
  await xp.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await xp.bringToFront();
  await sleep(2500);
  const xTab = await sw.evaluate(() => chrome.tabs.query({ url: 'https://x.com/*' }).then((t) => t[0]?.id));
  const qf = await swFor(QF_ID);
  const save = (m) => qf.evaluate(([to, msg]) => chrome.runtime.sendMessage(to, msg), [EXPECTED_ID, m]);
  const savedAt = Date.now();
  const postUrl = 'https://x.com/user3/status/186900000000000030';
  const okReply = await save({ type: 'save', tabId: xTab, platform: 'x', item_id: '186900000000000030', url: postUrl, at: savedAt });
  check('bookmarks: a save from Quiet Feed is answered ok', okReply?.ok === true, JSON.stringify(okReply));
  const noReply = await save({ type: 'save', tabId: xTab, platform: 'x', item_id: '186900000000000099', url: postUrl, at: savedAt });
  check('bookmarks: a save for a post not on the page is answered not ok (Quiet Feed then uses the site bookmark)', noReply?.ok === false, JSON.stringify(noReply));
  // No manual sync: a kept save uploads at once instead of waiting for the next 30 s batch.
  const savedRec = await until(() => [...server.state.records.values()].find((r) => r.type === 'item' && r.platform_item_id === '186900000000000030' && r.saved_at === savedAt), 5000);
  await options.bringToFront();
  check('bookmarks: the save reaches the server within seconds, with its time and link', savedRec?.action === 'save' && savedRec.url === postUrl, JSON.stringify(savedRec && { action: savedRec.action, saved_at: savedRec.saved_at, url: savedRec.url }));
  // 4d'. Undo: Quiet Feed's "unsave" takes that save back, answered like a save, and uploads at once.
  const unsavedAt = Date.now();
  const undoReply = await save({ type: 'unsave', tabId: xTab, platform: 'x', item_id: '186900000000000030', url: postUrl, at: unsavedAt });
  check('bookmarks: an Undo from Quiet Feed is answered ok', undoReply?.ok === true, JSON.stringify(undoReply));
  const undoAgain = await save({ type: 'unsave', tabId: xTab, platform: 'x', item_id: '186900000000000030', url: postUrl, at: Date.now() });
  check('bookmarks: an Undo of a post that is no longer saved is answered not ok', undoAgain?.ok === false, JSON.stringify(undoAgain));
  const unsavedRec = await until(() => [...server.state.records.values()].find((r) => r.type === 'item' && r.platform_item_id === '186900000000000030' && r.unsaved_at >= unsavedAt), 5000);
  check('bookmarks: the Undo reaches the server within seconds: no save time or link, unsaved_at set, action back', !!unsavedRec && unsavedRec.saved_at === undefined && unsavedRec.url === undefined && unsavedRec.action !== 'save', JSON.stringify(unsavedRec && { action: unsavedRec.action, saved_at: unsavedRec.saved_at, unsaved_at: unsavedRec.unsaved_at, url: unsavedRec.url }));
  await xp.close();
  await ctx.unroute('https://x.com/**');

  // 5. Revoked token → 401 → re-pair shown, uploads stop.
  server.state.revoked = true;
  await options.bringToFront();
  await options.click('#sync');
  await until(async () => (await options.evaluate(() => chrome.storage.local.get('status'))).status?.needsRepair, 10000);
  const st = (await options.evaluate(() => chrome.storage.local.get('status'))).status;
  check('401 → needsRepair, last error explains it', st?.needsRepair === true && /401/.test(st.lastError ?? ''), st?.lastError);
  await popup.reload();
  await popup.waitForSelector('body[data-ready="1"]');
  check('popup shows "re-pair needed"', (await popup.textContent('#health')) === 're-pair needed' && (await popup.isVisible('#repair')));
  // While the token is rejected nothing new is recorded (it could never upload).
  await sleep(500);
  const heldBefore = await bufferCount(options);
  const paused = await ctx.newPage();
  await paused.goto('https://news.ycombinator.com/show', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await paused.bringToFront();
  for (let i = 0; i < 4; i++) {
    await paused.mouse.move(300, 300 + i * 9);
    await paused.mouse.wheel(0, 250);
    await sleep(700);
  }
  await paused.goto('https://example.org/', { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await sleep(1500);
  const heldAfter = await bufferCount(options);
  check('re-pair needed: browsing records nothing new', heldAfter <= heldBefore, `${heldBefore} → ${heldAfter} buffered`);
  await paused.close();

  // 5b. One-click pairing from the dashboard: opens settings filled in, the user confirms, the old token is replaced.
  const dash = await ctx.newPage();
  const optionsCountBefore = ctx.pages().filter((p) => p.url().includes('/options.html')).length;
  // The offer raised by the page's own script, with no click on the page (the mock does it for ?unasked): nothing
  // happens. Not done with evaluate() here, which the browser counts as a click on the page.
  await dash.goto(`${server.url}/app/devices?unasked`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const shown = await Promise.all(ctx.pages().filter((p) => p.url().includes('/options.html')).map((p) => p.isVisible('#offer').catch(() => false)));
  const typed = await options.evaluate(() => document.querySelector('#code').value);
  check('an offer to pair from a page that was not clicked is ignored', !shown.some(Boolean) && shown.length === optionsCountBefore && typed !== 'SCRPT-00000', `${shown.length} options page(s), ${shown.filter(Boolean).length} showing an offer, code field "${typed}"`);
  await dash.goto(`${server.url}/app/devices`, { waitUntil: 'domcontentloaded' });
  await sleep(800);
  await dash.click('#here');
  const offerPage = await until(async () => {
    for (const p of ctx.pages()) {
      if (!p.url().includes('/options.html')) continue;
      if (await p.isVisible('#offer').catch(() => false)) return p;
    }
    return null;
  }, 10000);
  check('"Pair this browser" opens the extension settings with a confirm banner', !!offerPage, `${optionsCountBefore} options page(s) before`);
  if (offerPage) {
    const filled = await offerPage.evaluate(() => [document.querySelector('#serverUrl').value, document.querySelector('#code').value, document.querySelector('#offerServer').textContent]);
    check('the offer fills in the page origin and code, and names the server', filled[0] === server.url && filled[1] === PAIR_CODE && filled[2] === server.url, JSON.stringify(filled));
    const held = await offerPage.evaluate(() => [document.querySelector('#pair').disabled, document.activeElement?.id ?? '']);
    check('Connect is not given the focus when an offer arrives', held[1] !== 'pair', JSON.stringify(held));
    // Soft: on a slow run the second may already be over by the time this looks.
    soft('Connect is held for a moment after an offer', held[0] === true, JSON.stringify(held));
    const callsBefore = server.state.calls.length;
    await offerPage.click('#pair');
    await offerPage.waitForFunction(() => /Connected|Not connected/.test(document.querySelector('#pairMsg')?.textContent ?? ''), null, { timeout: 15000 });
    const msg = await offerPage.textContent('#pairMsg');
    check('confirming pairs the browser', /Connected as One click/.test(msg), msg);
    const pairCall = server.state.calls.slice(callsBefore).find((c) => c.path === '/pair');
    check('pairing again sends the current token so the server can replace it', pairCall?.auth === `Bearer ${store.config.token}`, pairCall?.auth);
    const st2 = (await offerPage.evaluate(() => chrome.storage.local.get('status'))).status;
    check('re-pairing clears "re-pair needed"', !st2?.needsRepair, JSON.stringify(st2));
  }
  await dash.close();

  // 6. Disconnect forgets token + buffer.
  options.once('dialog', (d) => d.accept());
  await options.click('#disconnect');
  await until(async () => !(await options.evaluate(() => chrome.storage.local.get('config'))).config, 5000);
  const after = await options.evaluate(() => chrome.storage.local.get(null));
  check('disconnect forgets the token and status, keeps the device id', !after.config && !after.status && after.deviceId === store.deviceId);
  await options.screenshot({ path: path.join(out, 'options.png'), fullPage: true });
} catch (e) {
  check('verify script ran to completion', false, e?.stack ?? String(e));
} finally {
  fs.writeFileSync(path.join(out, 'checks.json'), JSON.stringify(checks, null, 2));
  await ctx.close();
  await server.close();
  await new Promise((r) => notRr.close(r));
  const failed = checks.filter((c) => !c.ok && !c.soft).length;
  const warned = checks.filter((c) => !c.ok && c.soft).length;
  console.log(`\n${checks.length - failed - warned}/${checks.length} passed, ${failed} failed, ${warned} warnings`);
  process.exit(failed ? 1 : 0);
}
