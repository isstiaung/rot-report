// break-ui for the popup and the options page: loads the BUILT extension with worst-case local state (storage.local +
// IndexedDB, the same places the service worker writes) and screenshots both pages at real widths, 320 px, wide,
// 200 % zoom and dark mode. This harness is the data toggle: nothing here is in the build (verify/ isn't bundled).
// Usage (from apps/extension, after npm run build):
//   node verify/break-ui.mjs [out-dir]              every state × every view, screenshots + overflow checks
//   HEADED=1 node verify/break-ui.mjs [out-dir] worst   opens a window with a Demo / Worst case / Empty / One /
//                                                    Unpaired toggle on the page; Ctrl-C to stop
// The network is cut off except one stub page, so the extension never reaches a real server.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '../.output/chrome-mv3');
const out = path.resolve(process.argv[2] ?? path.join(here, 'out', 'break-ui'));
const only = process.argv[3];
const profile = path.resolve(here, '.profile-break-ui');
if (!fs.existsSync(path.join(ext, 'manifest.json'))) {
  console.error(`No build at ${ext}. Run npm run build first.`);
  process.exit(2);
}

const DAY = 86_400_000;
const LONG_DOMAIN = 'the-desk-daily-briefing-on-indian-startups.newsletter.example';

/** Local states. Each is what the service worker would have written; values at the caps the code enforces. */
function fixtures(now) {
  const day = (t) => new Date(t).toLocaleDateString('sv-SE'); // YYYY-MM-DD in the browser's zone (Asia/Kolkata)
  const today = day(now);
  const rollup = (visits, items, spans) => ({ visits, items, spans });
  const visit = (i, domain, ms, extra = {}) => ({ key: `V${i}`, day: today, domain, engaged_ms: ms, open_ms: ms, read_state: 'n/a', arrival: 'chosen', page_type: 'other', started_at: now - (i + 1) * 600_000, last: now - (i + 1) * 600_000 + ms, ...extra });

  const worstVisits = [];
  const domains = [LONG_DOMAIN, 'blogs.cityledger.ledgertimes.example', 'xn--i1b6b1a6a2e.xn--h2brj9c', 'subahkikhabar.ledgertimes.example', 'm.marketledger.ledgertimes.example', 'x.com', 'instagram.com', 'm.youtube.com'];
  for (let i = 0; i < 1284; i++) {
    const feed = i % 3 === 0;
    // About 6 1/2 minutes each: a 21-hour day and a 140-hour week on this device, the longest totals the label must hold.
    const ms = 380_000 + (i % 7) * 2000;
    worstVisits.push(visit(i, domains[i % domains.length], ms, {
      page_type: feed ? 'feed' : 'article',
      read_state: feed ? 'n/a' : ['read', 'partial', 'skim'][i % 3],
      arrival: ['chosen', 'served', 'redirect_blocked', 'unknown'][i % 4],
      started_at: now - i * 400_000,
      last: now - i * 400_000 + ms,
      day: i < 200 ? today : day(now - (1 + (i % 5)) * DAY),
    }));
  }
  const authors = [['instagram', 'bengaluru.street.food.walks.in'], ['youtube', 'கடற்கரை Kadarkarai 📰 தமிழ் செய்திகள் 24x7'], ['x', 'monsoon_desk_in'], ['instagram', 'the.mumbai.chai.diaries.daily'], ['x', 'j'], ['youtube', 'हँसी घर 😂 Official']];
  const worstItems = [];
  for (let i = 0; i < 12843; i++) {
    const [platform, author] = authors[i % authors.length];
    worstItems.push({ key: `I${i}`, day: i < 4000 ? today : day(now - (1 + (i % 5)) * DAY), platform, author, kind: 'post', arrival: ['served', 'chosen', 'unknown', 'redirect_blocked'][i % 4], blocked: i % 9 === 0, dwell_ms: 2000 });
  }
  const worstSpans = Array.from({ length: 40 }, (_, i) => ({ key: `S${i}`, day: today, kind: 'media', ms: 1_800_000 }));

  const settings = (extra = {}) => ({
    settings: {
      version: 42,
      thresholds: {},
      exclusions: { extra_hosts: [], allowed_hosts: [] },
      text_policy: { default: 'title_only', domains: {} },
      caps: { item_text: 4000, excerpt: 500, title: 300 },
      tombstones: [],
      ...extra,
    },
    etag: '"abc"',
    fetchedAt: now - 3 * 3_600_000,
  });

  const demoDefs = [
    { id: 'hn', version: '2026.12.10-1', source: 'bundled' },
    { id: 'instagram', version: '2026.12.12-2', source: 'bundled' },
    { id: 'x', version: '2026.12.19-1', source: 'remote' },
  ];
  return {
    unpaired: { storage: { deviceId: '01JFDEMO0000000000000000AB' }, idb: {} },
    empty: {
      storage: {
        config: { serverUrl: 'https://rotreport.example.com', token: 'idt_x', deviceName: 'Brave on laptop', pairedAt: now - 60_000 },
        deviceId: '01JFDEMO0000000000000000AB',
        status: { failures: 0, rejectedTotal: 0 },
        capabilities: { mode: 'full', missing: [], checkedAt: now },
        activeDefinitions: [],
        tags: {},
      },
      idb: { rollup: rollup([], [], []), buffer: 0 },
      web: null,
    },
    demo: {
      storage: {
        config: { serverUrl: 'https://rotreport.example.com', token: 'idt_x', deviceName: 'Brave on laptop', pairedAt: now - 9 * DAY },
        deviceId: '01JFDEMO0000000000000000AB',
        status: { failures: 0, rejectedTotal: 0, lastSyncAt: now - 4 * 60_000, lastAttemptAt: now - 4 * 60_000, lastAccepted: 37 },
        capabilities: { mode: 'full', missing: [], checkedAt: now },
        activeDefinitions: demoDefs,
        tags: { 'domain:thecoastalpost.example': { valued: true, at: now } },
      },
      idb: {
        rollup: rollup(
          [visit(0, 'x.com', 1_500_000, { page_type: 'feed', arrival: 'served' }), visit(1, 'thecoastalpost.example', 600_000, { page_type: 'article', read_state: 'read' }), visit(2, 'news.ycombinator.com', 900_000, { page_type: 'feed' })],
          Array.from({ length: 42 }, (_, i) => ({ key: `I${i}`, day: today, platform: i % 2 ? 'x' : 'hn', author: i % 2 ? 'priya_builds' : 'anjali_dev', kind: 'post', arrival: i % 3 ? 'served' : 'chosen', blocked: i % 10 === 0, dwell_ms: 2000 })),
          [],
        ),
        buffer: 3,
        settings: settings({ exclusions: { extra_hosts: ['example.org'], allowed_hosts: [] } }),
        defs: { lastGood: {}, checkedAt: now - 3_600_000 },
      },
      web: 'thecoastalpost.example',
    },
    one: {
      storage: {
        config: { serverUrl: 'https://rotreport.example.com', token: 'idt_x', deviceName: 'J', pairedAt: now - DAY },
        deviceId: '01JFDEMO0000000000000000AB',
        status: { failures: 1, rejectedTotal: 1, lastSyncAt: now - 61_000, lastAttemptAt: now - 1000, lastAccepted: 1, lastError: 'HTTP 503', lastErrorAt: now - 1000, nextAttemptAt: now + 60_000, lastRejected: [{ id: 'a', reason: 'invalid_tz' }], bufferEvicted: 1 },
        capabilities: { mode: 'content-only', missing: ['tabs'], checkedAt: now },
        activeDefinitions: [demoDefs[0]],
        tags: {},
      },
      idb: {
        rollup: rollup([visit(0, 'x.com', 60_000, { page_type: 'feed' })], [{ key: 'I1', day: today, platform: 'x', author: 'j', kind: 'post', arrival: 'chosen', blocked: false, dwell_ms: 1000 }], [{ key: 'S1', day: today, kind: 'media', ms: 60_000 }]),
        buffer: 1,
        settings: settings({ exclusions: { extra_hosts: ['a.in'], allowed_hosts: ['b.in'] }, text_policy: { default: 'none', domains: { 'x.com': 'full' } } }),
        defs: { lastGood: {}, checkedAt: now - 1000, rejected: { instagram: 'needs core 0.2.0' } },
      },
      web: 'x.com',
    },
    worst: {
      storage: {
        // Device name: 80 characters (server cap). Server URL: a long self-hosted address (.example: never resolves).
        config: { serverUrl: 'https://rot-report-personal-reading-dashboard.blr1.home-server.example', token: 'idt_x', deviceName: 'Brave on the office ThinkPad X1 Carbon Gen 11 (Bengaluru, 14th floor, desk 1432)'.slice(0, 80), pairedAt: now - 400 * DAY },
        deviceId: '01JFWORSTCASE0DEVICE0ID0AB',
        status: {
          failures: 17,
          rejectedTotal: 128_431,
          lastSyncAt: now - 3 * DAY,
          lastAttemptAt: now - 30_000,
          lastAccepted: 499,
          lastError: 'Server error 500 (internal_error): D1_ERROR: too many SQL variables at offset 3120: SQLITE_ERROR while handling POST https://rot-report-personal-reading-dashboard.blr1.home-server.example/ingest',
          lastErrorAt: now - 30_000,
          nextAttemptAt: now + 6 * 3_600_000,
          lastRejected: [{ id: 'a', reason: 'text_over_cap:text' }, { id: 'b', reason: 'invalid_author' }, { id: 'c', reason: 'timestamp_in_future' }, { id: 'd', reason: 'unknown_kind' }],
          bufferEvicted: 128_431,
        },
        capabilities: { mode: 'content-only', missing: ['tabs.onActivated', 'windows.onFocusChanged', 'webNavigation.onCommitted', 'alarms.create', 'idle.onStateChanged'], checkedAt: now },
        activeDefinitions: [
          { id: 'x', version: '2026.12.19-12', source: 'remote' },
          { id: 'instagram', version: '2026.12.12-2', source: 'last-good' },
          { id: 'hn', version: '2026.12.10-1', source: 'bundled' },
          { id: 'youtube', version: '2026.11.30-10', source: 'remote' },
          { id: 'reddit-old-and-new-layouts', version: '2026.12.01-3', source: 'bundled' },
          { id: 'linkedin', version: '2026.12.18-1', source: 'last-good' },
          { id: 'cityledger', version: '2026.12.17-4', source: 'remote' },
          { id: 'threads', version: '2026.12.02-1', source: 'bundled' },
        ],
        tags: { [`domain:${LONG_DOMAIN}`]: { valued: false, at: now } },
        forceContentOnly: false,
      },
      idb: {
        rollup: rollup(worstVisits, worstItems, worstSpans),
        buffer: 1284,
        settings: settings({
          exclusions: {
            extra_hosts: ['netbanking.hdfcbank.com', 'onlinesbi.sbi', 'retail.onlinesbi.sbi', 'incometax.gov.in', 'eportal.incometax.gov.in', 'uidai.gov.in', 'myaadhaar.uidai.gov.in', 'digilocker.gov.in', 'web.whatsapp.com', 'mail.zoho.in', 'practo.com', 'apollo247.com', 'paytm.com', 'phonepe.com', 'groww.in', 'kite.zerodha.com', 'console.zerodha.com', 'coin.zerodha.com', 'policybazaar.com', 'irctc.co.in', 'xn--i1b6b1a6a2e.xn--h2brj9c'],
            allowed_hosts: ['docs.google.com', 'mail.google.com'],
          },
          text_policy: { default: 'title_only', domains: { 'x.com': 'full', 'instagram.com': 'full', 'blogs.cityledger.ledgertimes.example': 'full', [LONG_DOMAIN]: 'none', 'm.youtube.com': 'title_only', 'subahkikhabar.ledgertimes.example': 'full' } },
          client_updates: { extension: { latest: '0.10.12', url: 'https://github.com/example/rot-report/releases/latest' } },
        }),
        defs: {
          lastGood: {},
          checkedAt: now - 2 * DAY,
          error: 'manifest: signature does not verify against the bundled public key (key id 7f3a9c2e…); keeping last good and bundled definitions until the next check succeeds',
          rejected: { instagram: 'needs collector core 0.2.0 or newer (this build has 0.1.7)', 'reddit-old-and-new-layouts': 'version 2026.11.01-1 is older than the bundled 2026.12.01-3', youtube: 'invalid selector in surfaces[3].match' },
        },
      },
      web: LONG_DOMAIN,
    },
  };
}

/** Runs in an extension page: replace storage.local and the extension's IndexedDB with one state. */
async function applyState(page, state) {
  await page.evaluate(async (s) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set(s.storage);
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('rotreport');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const stores = ['buffer', 'kv', 'rv', 'ri', 'rs'].filter((n) => db.objectStoreNames.contains(n));
    const t = db.transaction(stores, 'readwrite');
    for (const n of stores) t.objectStore(n).clear();
    const ro = s.idb.rollup;
    if (ro) {
      for (const r of ro.visits) t.objectStore('rv').put(r);
      for (const r of ro.items) t.objectStore('ri').put(r);
      for (const r of ro.spans) t.objectStore('rs').put(r);
    }
    for (let i = 0; i < (s.idb.buffer ?? 0); i++) t.objectStore('buffer').put({ key: `focus_span:B${i}`, rec: { type: 'focus_span', id: `B${i}` }, rev: 1, at: Date.now() });
    if (s.idb.settings) t.objectStore('kv').put(s.idb.settings, 'settings');
    if (s.idb.defs) t.objectStore('kv').put(s.idb.defs, 'definitions');
    await new Promise((res, rej) => {
      t.oncomplete = res;
      t.onerror = () => rej(t.error);
    });
    db.close();
  }, state);
}

const VIEWS = {
  popup: [
    ['320', { width: 320, height: 600 }],
    ['460', { width: 460, height: 600 }],
    ['phone390', { width: 390, height: 844 }],
    ['dark320', { width: 320, height: 600 }, { colorScheme: 'dark' }],
    ['dark460', { width: 460, height: 600 }, { colorScheme: 'dark' }],
  ],
  options: [
    ['320', { width: 320, height: 800 }],
    ['390', { width: 390, height: 844 }],
    ['1280', { width: 1280, height: 900 }],
    ['2560', { width: 2560, height: 1200 }],
    // 200 % browser zoom on a 1280 × 900 window: the page lays out in 640 × 450 CSS pixels.
    ['zoom200', { width: 640, height: 450 }],
    ['dark390', { width: 390, height: 844 }, { colorScheme: 'dark' }],
    ['dark1280', { width: 1280, height: 900 }, { colorScheme: 'dark' }],
  ],
};

async function main() {
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: !process.env.HEADED,
    viewport: { width: 1200, height: 900 },
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  // No real network: one stub page per "current tab" domain, everything else refused.
  await ctx.route(/^https?:\/\//, (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/break-ui') return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><title>${u.hostname}</title><h1>${u.hostname}</h1>${'<p>text</p>'.repeat(40)}` });
    return route.abort();
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const base = `chrome-extension://${new URL(sw.url()).host}`;
  const now = Date.now();
  const F = fixtures(now);
  const results = [];

  async function load(name) {
    const st = F[name];
    const setup = await ctx.newPage();
    await setup.goto(`${base}/options.html`);
    await applyState(setup, st);
    if (st.web) {
      await setup.goto(`https://${st.web}/break-ui`).catch(() => {});
      await setup.mouse.wheel(0, 200);
      await setup.waitForTimeout(1200);
    }
    // The worker may have written status after its own (blocked) sync attempt: put the fixture's back.
    const back = await ctx.newPage();
    await back.goto(`${base}/options.html`);
    await back.evaluate(async (s) => chrome.storage.local.set({ status: s.status ?? {}, capabilities: s.capabilities, activeDefinitions: s.activeDefinitions ?? [] }), st.storage);
    await back.close();
    return setup;
  }

  if (process.env.HEADED) {
    const states = ['demo', 'worst', 'empty', 'one', 'unpaired'];
    let current = only ?? 'worst';
    const setup = await load(current);
    const page = await ctx.newPage();
    await page.exposeBinding('__breakUi', async (_src, name) => {
      current = name;
      await load(name).then((p) => p.close());
      await page.reload();
    });
    const bar = (cur) => `const n=document.createElement('nav');n.style.cssText='position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;gap:2px;padding:3px;background:#d9dce1;border-radius:999px;font:12px system-ui';for(const s of ${JSON.stringify(states)}){const b=document.createElement('button');b.textContent=s;b.style.cssText='min-height:0;padding:4px 10px;border:0;border-radius:999px;color:#111;background:'+(s===${JSON.stringify(cur)}?'#fff':'transparent');b.onclick=()=>__breakUi(s);n.append(b)}document.body.append(n)`;
    page.on('load', () => page.evaluate(bar(current)).catch(() => {}));
    await page.goto(`${base}/popup.html`);
    await setup.close();
    console.log('HEADED: popup open with the toggle; open options.html in the same window to compare. Ctrl-C to stop.');
    await new Promise(() => {});
  }

  for (const name of only ? [only] : ['demo', 'worst', 'empty', 'one', 'unpaired']) {
    const setup = await load(name);
    for (const [pageName, views] of Object.entries(VIEWS)) {
      for (const [view, viewport, opt = {}] of views) {
        const p = await ctx.newPage();
        await p.setViewportSize(viewport);
        if (opt.colorScheme) await p.emulateMedia({ colorScheme: opt.colorScheme });
        await p.goto(`${base}/${pageName}.html`);
        await p.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
        const metrics = await p.evaluate(() => {
          const over = [];
          const vw = document.documentElement.clientWidth;
          for (const el of document.querySelectorAll('body *')) {
            const r = el.getBoundingClientRect();
            if (!r.width || getComputedStyle(el).visibility === 'hidden') continue;
            if (r.right > vw + 1 || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.children.length === 0)
              over.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').join('.') : ''} right=${Math.round(r.right)} sw=${el.scrollWidth} cw=${el.clientWidth}`);
          }
          return { pageOverflow: document.documentElement.scrollWidth > vw + 1, scrollWidth: document.documentElement.scrollWidth, vw, over: over.slice(0, 12) };
        });
        const file = path.join(out, `${pageName}-${name}-${view}.png`);
        await p.screenshot({ path: file, fullPage: true });
        results.push({ page: pageName, state: name, view, ...metrics });
        if (pageName === 'popup' && (await p.isVisible('#tabWeek'))) {
          await p.click('#tabWeek');
          await p.screenshot({ path: path.join(out, `${pageName}-${name}-${view}-week.png`), fullPage: true });
        }
        if (metrics.pageOverflow || metrics.over.length) console.log(`OVERFLOW ${pageName} ${name} ${view}: page ${metrics.scrollWidth}/${metrics.vw}  ${metrics.over.join(' | ')}`);
        await p.close();
      }
    }
    await setup.close();
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`${results.length} screenshots in ${out}; ${results.filter((r) => r.pageOverflow).length} with horizontal page overflow`);
  await ctx.close();
}

await main();
