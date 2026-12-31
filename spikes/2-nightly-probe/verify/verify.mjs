// Desktop verification for the probe extension.
// Usage (from spikes/2-nightly-probe): npm run build && node verify/verify.mjs
// Env: HEADED=1 to watch it; SKIP_ALARM=1 to skip the 70 s wait for the first alarm.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '../.output/chrome-mv3');
const out = path.resolve(here, 'out');
const profile = path.resolve(here, '.profile');
const EXPECTED_ID = 'bmadbpgoiggbemecnicahfjipndnphia';

if (!fs.existsSync(path.join(ext, 'manifest.json'))) {
  console.error(`No build at ${ext}. Run npm run build first.`);
  process.exit(2);
}
fs.rmSync(profile, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const checks = [];
const check = (name, ok, detail = '', soft = false) => {
  checks.push({ name, ok: !!ok, detail, soft });
  console.log(`${ok ? 'PASS' : soft ? 'WARN' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`);
};
const soft = (name, ok, detail = '') => check(name, ok, detail, true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ctx = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', // full Chromium in new headless mode; headless-shell cannot load extensions
  headless: !process.env.HEADED,
  acceptDownloads: true,
  viewport: { width: 1200, height: 900 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

try {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const id = new URL(sw.url()).host;
  check('extension loaded, SW running', !!sw, sw.url());
  check('extension ID pinned by manifest key', id === EXPECTED_ID, id);
  const base = `chrome-extension://${id}`;

  const storage = async (page) => page.evaluate(() => chrome.storage.local.get(null));

  // 1. Results page + suite results.
  await sleep(2500);
  const results = await ctx.newPage();
  await results.goto(`${base}/results.html`);
  await results.waitForSelector('#probes tr');

  // 2. Options page: set the fetch URL through the UI (HN already has host permission).
  const options = await ctx.newPage();
  await options.goto(`${base}/options.html`);
  await options.fill('#fetchUrl', 'https://news.ycombinator.com/robots.txt');
  await options.click('#fetchNow');
  await options.waitForFunction(() => document.querySelector('#msg')?.textContent?.includes('Fetch probe ran'), null, { timeout: 15000 });

  // 3. Popup page (opened as a tab here; on device it is the action popup).
  const popup = await ctx.newPage();
  await popup.goto(`${base}/popup.html`);
  await popup.waitForFunction(() => !document.querySelector('#summary')?.textContent?.startsWith('Loading'));
  await popup.close();

  // 4. Hacker News: content script, input counts, fixture capture.
  const hn = await ctx.newPage();
  await hn.goto('https://news.ycombinator.com/', { waitUntil: 'domcontentloaded' });
  await hn.bringToFront();
  const fab = await hn.waitForSelector('#info-diet-probe-fab', { timeout: 15000 });
  check('content script injected the snap button on HN', !!fab);
  await hn.mouse.move(400, 400);
  await hn.mouse.wheel(0, 600);
  await hn.keyboard.press('ArrowDown');
  await hn.mouse.click(600, 20);
  await sleep(500);

  const deliverPromise = ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/deliver.html'), timeout: 20000 });
  await fab.click();
  const deliver = await deliverPromise;
  const dl = await deliver.waitForEvent('download', { timeout: 20000 }).catch((e) => e);
  let fixturePath = '';
  if (dl instanceof Error) {
    check('fixture auto-download from deliver page', false, String(dl));
  } else {
    fixturePath = path.join(out, dl.suggestedFilename());
    await dl.saveAs(fixturePath);
    check('fixture auto-download from deliver page', /^hn-desktop-\d{8}-\d{4}\.html$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  }
  // Record the human confirmation the way a user would.
  await deliver.click('text=Yes, it downloaded').catch(() => {});

  if (fixturePath) {
    const html = fs.readFileSync(fixturePath, 'utf8');
    const body = html.replace(/<style[\s\S]*?<\/style>/gi, '');
    // Strip tags, then drop entity names (&nbsp; etc. are serializer output, not page text).
    const textOnly = body.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;|&#x?[0-9a-f]+;/gi, ' ');
    check('fixture: header comment with url/viewport/dpr/ua/scrub', /url: https:\/\/news\.ycombinator\.com\/\s/.test(html) && /viewport: \d+x\d+/.test(html) && /devicePixelRatio:/.test(html) && /scrub: on/.test(html));
    check('fixture: no <script>/<noscript>/<iframe>', !/<(script|noscript|iframe)[\s>]/i.test(html));
    check('fixture: no inline on* handlers', !/\son[a-z]+\s*=/i.test(body.replace(/<!--[\s\S]*?-->/g, '')));
    check('fixture: probe button removed', !html.includes('info-diet-probe-fab'));
    check('fixture: HN structure kept (class="athing", "titleline", hrefs)', html.includes('athing') && html.includes('titleline') && /href="item\?id=\d+/.test(html));
    // UI labels ("new", "More", "Ad", "Following") are kept on purpose (lib/snapshot.ts LABEL_WORDS); ignore those words.
    const LABELS = new Set(['ad','ads','promoted','sponsored','paid','partnership','suggested','for','you','following','follow','who','to','reposted','repost','quote','pinned','reels','reel','explore','home','trending','live','show','more','replies','reply','liked','new','posts','post','stories','story','close','friends']);
    const scrubbable = textOnly.split(/\s+/).filter((w) => !LABELS.has(w.toLowerCase().replace(/[^a-z]/g, ''))).join(' ');
    const letters = (scrubbable.match(/[A-Za-wyzA-Z]/g) ?? []).filter((c) => c !== 'x').length;
    const digits = (textOnly.match(/[1-9]/g) ?? []).length;
    check('fixture: text scrubbed (no letters other than x, no digits other than 0 in text nodes)', letters === 0 && digits === 0, `stray letters=${letters} digits=${digits}`);
    check('fixture: <title> scrubbed', /<title>xxxxxx xxxx<\/title>/.test(html), (html.match(/<title>.*?<\/title>/) ?? [''])[0]);
    check('fixture: no auth=/token= params left in URLs', !/[?&;](auth|token)=/i.test(html));
    check('fixture: size', html.length > 10000, `${Math.round(html.length / 1024)} KB`);
  }

  // 4b. Same page at a phone-sized viewport: filename must say "mobile".
  await hn.setViewportSize({ width: 390, height: 844 });
  await sleep(300);
  const deliver2P = ctx.waitForEvent('page', { predicate: (p) => p.url().includes('/deliver.html'), timeout: 20000 });
  await hn.click('#info-diet-probe-fab');
  const deliver2 = await deliver2P;
  const dl2 = await deliver2.waitForEvent('download', { timeout: 20000 }).catch((e) => e);
  check('phone-width capture named <site>-mobile-<stamp>.html', !(dl2 instanceof Error) && /^hn-mobile-\d{8}-\d{4}\.html$/.test(dl2.suggestedFilename()), dl2 instanceof Error ? String(dl2) : dl2.suggestedFilename());
  if (!(dl2 instanceof Error)) await dl2.saveAs(path.join(out, dl2.suggestedFilename()));
  await deliver2.close();
  await hn.setViewportSize({ width: 1200, height: 900 });

  // 5. Results page buttons: download report, copy report.
  await results.bringToFront();
  const repDlP = results.waitForEvent('download', { timeout: 10000 }).catch((e) => e);
  await results.click('#download');
  const repDl = await repDlP;
  if (repDl instanceof Error) check('report download via <a download>', false, String(repDl));
  else {
    const p = path.join(out, repDl.suggestedFilename());
    await repDl.saveAs(p);
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    check('report download via <a download>, valid JSON', j.kind === 'info-diet nightly probe report', repDl.suggestedFilename());
    await results.click('#feedback >> text=Yes, it downloaded').catch(() => {});
  }
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base }).catch(() => {});
  await results.click('#copy');
  await results.waitForFunction(() => /copied|failed/i.test(document.querySelector('#msg')?.textContent ?? ''), null, { timeout: 10000 });
  check('copy report to clipboard', /copied/i.test(await results.textContent('#msg')), await results.textContent('#msg'));

  // 5b. Real action popup (not a tab), via chrome.action.openPopup().
  const popupOpen = await results
    .evaluate(async () => {
      try {
        await chrome.action.openPopup();
        return 'ok';
      } catch (e) {
        return String(e);
      }
    })
    .catch((e) => String(e));
  await sleep(1500);
  const pp = (await storage(results)).probes?.['page.popup'];
  soft('action popup opened via chrome.action.openPopup()', /NOT in a tab/.test(pp?.details ?? ''), `openPopup: ${popupOpen}; probe: ${pp?.details}`);

  // 5c. Logged-out X and Instagram: the content script should still run.
  for (const [site, url] of [
    ['x', 'https://x.com/'],
    ['ig', 'https://www.instagram.com/'],
  ]) {
    const p = await ctx.newPage();
    try {
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const b = await p.waitForSelector('#info-diet-probe-fab', { timeout: 20000 }).catch(() => null);
      soft(`content script ran on ${url} (logged out)`, !!b);
    } catch (e) {
      soft(`content script ran on ${url} (logged out)`, false, String(e).split('\n')[0]);
    }
    await p.close();
  }

  // 6. Tab switching and a second window for tabs.onActivated / windows.onFocusChanged.
  await results.evaluate(() => chrome.windows.create({ url: 'about:blank', focused: true })).catch(() => {});
  await sleep(800);
  await hn.bringToFront();
  await sleep(300);
  await results.bringToFront();

  // 7. Wait for the first alarm (created with delayInMinutes: 1).
  if (!process.env.SKIP_ALARM) {
    console.log('waiting 70 s for the first alarm...');
    await sleep(70_000);
  }
  else await sleep(11_500); // MO/IO probes report 10 s after page load
  await hn.evaluate(() => window.dispatchEvent(new Event('pagehide'))); // force a counts flush
  await sleep(1500);

  const st = await storage(results);
  fs.writeFileSync(path.join(out, 'desktop-storage.json'), JSON.stringify(st, null, 2));
  const probes = st.probes ?? {};
  console.log('\n--- probe table ---');
  for (const p of Object.values(probes).sort((a, b) => a.id.localeCompare(b.id))) {
    console.log(`${p.status.padEnd(8)} ${p.id.padEnd(28)} ${p.details}${p.tally ? ' ' + JSON.stringify(p.tally) : ''}`);
  }
  console.log('-------------------\n');

  const must = ['storage.local', 'indexedDB.sw', 'tabs.query', 'windows.getAll', 'webNavigation.onCommitted', 'idle.queryState', 'alarms.create', 'page.results', 'page.options', 'page.popup', 'cs.hn', 'cs.hn.sendMessage', 'fixture.capture', 'fixture.idb', 'fixture.deliverTab', 'fetch', 'tabs.onUpdated', 'tabs.onActivated'];
  if (!process.env.SKIP_ALARM) must.push('alarms.onAlarm');
  for (const idp of must) check(`probe ${idp} = pass`, probes[idp]?.status === 'pass', probes[idp]?.details ?? 'missing');
  check('content script input counts reached SW', (probes['cs.hn.input']?.count ?? 0) > 0, JSON.stringify(probes['cs.hn.input']?.tally ?? {}));
  soft('windows.onFocusChanged fired (often silent in headless)', probes['windows.onFocusChanged']?.status === 'pass', probes['windows.onFocusChanged']?.details);
  check('event log has entries', (st.events ?? []).length > 5, `${(st.events ?? []).length} events`);
  const caps = await results.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('probe');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return new Promise((res) => {
      const q = db.transaction('captures').objectStore('captures').getAll();
      q.onsuccess = () => res(q.result.map((c) => ({ filename: c.filename, bytes: c.bytes })));
    });
  });
  check('capture listed in IndexedDB (fallback path)', caps.length > 0, JSON.stringify(caps));
} finally {
  await ctx.close();
}

const failed = checks.filter((c) => !c.ok && !c.soft);
const warned = checks.filter((c) => !c.ok && c.soft);
fs.writeFileSync(path.join(out, 'checks.json'), JSON.stringify(checks, null, 2));
console.log(`\n${checks.length - failed.length - warned.length}/${checks.length} checks passed, ${failed.length} failed, ${warned.length} soft warnings`);
process.exit(failed.length ? 1 : 0);
