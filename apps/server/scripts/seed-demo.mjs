// Fills a LOCAL server (wrangler dev) with five weeks of made-up browsing so the dashboard has something to show.
// Everything goes through the real device API (/pair, /ingest), like a paired extension would send it.
//   npm run dev            (in another terminal)
//   node scripts/seed-demo.mjs [base]       default http://localhost:8787
// Refuses any non-localhost server: this is demo data, never for your real instance.
const BASE = process.argv[2] ?? 'http://localhost:8787';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) {
  console.error('seed-demo only runs against a local server (http://localhost:…).');
  process.exit(1);
}

let seq = 0;
const rid = (p) => `01DEMO${p}${String(++seq).padStart(18, '0')}`;
let rnd = 42;
const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (a) => a[Math.floor(rand() * a.length)];
const DEVICE = '01DEMODEVICE00000000000000';
const BASEREC = { schema_version: 1, collector_version: '0.1.3', device_id: DEVICE, tz: 'UTC', utc_offset_min: 0 };

const FEEDS = [
  { domain: 'x.com', platform: 'x', surfaces: [['x:for_you', 'served'], ['x:following', 'chosen']], authors: ['priya_builds', 'rohan_reads', 'vishnu_k', 'owl_checks', 'thecityledger', 'gadgetdesk'] },
  { domain: 'instagram.com', platform: 'instagram', surfaces: [['ig:home', 'chosen'], ['ig:reels', 'served'], ['ig:explore', 'served']], authors: ['trailnotes', 'friend.one', 'friend.two', 'memes.daily'] },
  { domain: 'news.ycombinator.com', platform: 'hn', surfaces: [['hn:front', 'served'], ['hn:item', 'chosen']], authors: ['anjali_dev', 'rohan_reads', 'priya_builds', 'vishnu_k'] },
];
const ARTICLES = [
  ['nytimes.com', 'The week in review'], ['theverge.com', 'A new phone, reviewed'], ['arxiv.org', 'Scaling laws revisited'],
  ['github.com', 'cloudflare/workers-sdk'], ['en.wikipedia.org', 'Information diet'], ['lwn.net', 'Kernel news'],
  ['quantamagazine.org', 'A proof, explained'], ['substack.com', 'Notes on attention'],
];
const TEXTS = ['A thread about compilers', 'Look at this sunset', 'Hot take on remote work', 'New paper on sparse models', 'Ask HN: what are you reading?', 'Breaking: markets move', 'Recipe for a lazy dinner'];

const DAY = 86_400_000;
const now = Date.now();
const start = now - 35 * DAY;
const records = [];

for (let d = 0; d < 35; d++) {
  const day = start + d * DAY;
  const sessions = 4 + Math.floor(rand() * 6);
  for (let s = 0; s < sessions; s++) {
    // Mornings, evenings and the occasional late night.
    const hour = pick([7, 8, 9, 12, 13, 18, 19, 20, 21, 22, 23, 1]);
    const t0 = day - (day % DAY) + hour * 3_600_000 + Math.floor(rand() * 50) * 60_000;
    if (t0 > now - 3_600_000) continue;
    if (rand() < 0.65) {
      const f = pick(FEEDS);
      const [surface, arrival] = pick(f.surfaces);
      const engaged = (2 + Math.floor(rand() * 18)) * 60_000;
      const v = rid('V');
      records.push({ ...BASEREC, type: 'visit', id: v, source: 'extension', url: `https://${f.domain}/`, domain: f.domain, title: f.domain, excerpt: '', word_count: 0, page_type: 'feed', surface, arrival, started_at: t0, last_heartbeat_at: t0 + engaged + 60_000, open_ms: engaged + 60_000, engaged_ms: engaged, max_scroll_pct: 100, read_state: 'n/a', blocker_active: false, feed_mode: 'normal' });
      const n = 5 + Math.floor(rand() * 25);
      for (let i = 0; i < n; i++) {
        const blocked = rand() < 0.08;
        records.push({ ...BASEREC, type: 'item', id: rid('I'), visit_id: v, platform: f.platform, platform_item_id: String(1e6 + seq), kind: blocked ? 'ad' : pick(['post', 'post', 'post', 'repost', 'link']), author: pick(f.authors), text: blocked ? '' : pick(TEXTS), first_seen_at: t0 + i * 20_000, dwell_ms: blocked ? 0 : 500 + Math.floor(rand() * 15_000), max_visible_pct: 100, action: rand() < 0.1 ? 'like' : rand() < 0.05 ? 'open' : 'none', arrival, ...(blocked ? { blocked_by: 'xAds' } : {}) });
      }
      records.push({ ...BASEREC, type: 'focus_span', id: rid('S'), visit_id: v, started_at: t0, ended_at: t0 + engaged, kind: 'focused' });
    } else {
      const [domain, title] = pick(ARTICLES);
      const engaged = (1 + Math.floor(rand() * 12)) * 60_000;
      const words = 600 + Math.floor(rand() * 3000);
      const scroll = Math.floor(rand() * 100);
      records.push({ ...BASEREC, type: 'visit', id: rid('V'), source: 'extension', url: `https://${domain}/${seq}`, domain, title, excerpt: `${title}…`, word_count: words, page_type: 'article', arrival: pick(['chosen', 'chosen', 'served']), started_at: t0, last_heartbeat_at: t0 + engaged, open_ms: engaged, engaged_ms: engaged, max_scroll_pct: scroll, read_state: scroll > 80 ? 'read' : scroll > 40 ? 'partial' : 'skim', blocker_active: false, feed_mode: 'normal' });
    }
  }
}

const admin = { 'Content-Type': 'application/json', Origin: BASE };
const pc = await (await fetch(`${BASE}/api/pairing-codes`, { method: 'POST', headers: admin, body: JSON.stringify({ device_name: 'Demo laptop' }) })).json();
const pair = await (await fetch(`${BASE}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: pc.code, device_id: DEVICE, device_name: 'Demo laptop' }) })).json();
if (!pair.token) throw new Error(`pairing failed: ${JSON.stringify(pair)}`);
let sent = 0;
let rejected = 0;
for (let i = 0; i < records.length; i += 400) {
  const res = await fetch(`${BASE}/ingest`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pair.token}` }, body: JSON.stringify({ records: records.slice(i, i + 400), sent_at: Date.now() }) });
  const body = await res.json();
  if (!res.ok) throw new Error(`ingest ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  sent += records.slice(i, i + 400).length;
  rejected += body.rejected?.length ?? 0;
}
for (const job of ['rules', 'daily', 'weekly']) await fetch(`${BASE}/api/jobs/${job}`, { method: 'POST', headers: admin, body: '{}' });
console.log(`seeded ${sent} records (${rejected} rejected) over 35 days. Open ${BASE}/app`);
if (rejected) process.exitCode = 1;
