// Worst-case and one-of-everything data for the dashboard, for break-ui (scripts/break-ui.mjs). LOCAL servers only.
// Everything a device or the dashboard could send goes through the real API (/pair, /ingest, /api/*), at the limits the
// server accepts (src/ingest.ts validateRecord, src/settings.ts sanitizeSettings, src/tokens.ts). Two things have no
// API because the AI writes them (the weekly narrative and label batches): those rows go into the local D1 directly,
// via the `sql` callback, never into markup.
//   import { seedWorst, seedOne } from './seed-worst.mjs'
//   await seedWorst({ base, cookie, sql })

const DAY = 86_400_000;
const IST = { tz: 'Asia/Kolkata', utc_offset_min: 330 };

/** Values at the server's limits, for plausible Indian browsing. Kept here so the fixture is the regression test. */
export const WORST = {
  // 80 is the device-name cap (src/tokens.ts, src/api.ts).
  devices: [
    { id: '01WORSTDEVICE0THINKPADX1C11', name: 'Brave on the office ThinkPad X1 Carbon Gen 11 (Bengaluru, 14th floor, desk 1432)'.slice(0, 80), reported: 'Brave 1.85 on Windows 11 Pro 24H2 (ThinkPad X1 Carbon Gen 11, work profile)', ...IST, collector: '0.1.7-beta.3+brave.windows.20261219.ab12' },
    { id: '01WORSTDEVICE00000000PIXEL8A', name: 'Pixel 8a', reported: 'Pixel 8a', ...IST, collector: '0.1.7' },
    { id: '01WORSTDEVICE00000000000000J', name: 'J', reported: 'J', ...IST, collector: '0.1.7' },
    { id: '01WORSTDEVICE0000AMMASPHONE0', name: '📱 Amma’s phone (Redmi Note 13 Pro+ 5G)', reported: 'Kiwi Browser on Android 14', ...IST, collector: '0.1.6' },
    { id: '01WORSTDEVICE00000DEVANAGARI', name: 'दफ़्तर का लैपटॉप — Chrome', reported: 'दफ़्तर का लैपटॉप — Chrome', tz: 'America/Argentina/ComodRivadavia', utc_offset_min: -180, collector: '0.1.7' },
  ],
  feeds: [
    { domain: 'x.com', platform: 'x', surfaces: [['x:for_you', 'served'], ['x:following', 'chosen']],
      // X handles: up to 15 characters, and the odd one-letter legacy handle.
      authors: ['monsoon_desk_in', 'MeeraWritesNow', 'cityhall_news', 'j', 'BLR_WIRE', 'TheCityLedger', 'the_ledger', 'leela_pnt', 'TheChaiDesk', 'desk_monsoon_in', 'priya_builds', 'GULLY_XI', 'blrtv', 'PRB_Updates', 'owl_checks'] },
    { domain: 'instagram.com', platform: 'instagram', surfaces: [['ig:home', 'chosen'], ['ig:reels', 'served'], ['ig:explore', 'served']],
      // Instagram usernames: up to 30 characters.
      authors: ['bengaluru.street.food.walks.in', 'the.mumbai.chai.diaries.daily', 'coastal_rains_live_updates_tn', 'facesofthecity', 'a', 'cinema.memes.unofficial.2026', 'backwater_trails_travel_page', 'tiffinbox'] },
    { domain: 'news.ycombinator.com', platform: 'hn', surfaces: [['hn:front', 'served'], ['hn:item', 'chosen']], authors: ['anjali_dev', 'rohan_reads', 'vishnu_k', 'vishnu_k', 'throwaway_bangalore_2026_acct'] },
    { domain: 'm.youtube.com', platform: 'youtube', surfaces: [['yt:home', 'served'], ['yt:subscriptions', 'chosen'], ['yt:shorts', 'served']],
      // Channel names, emoji and Devanagari included; author is capped at 200.
      authors: ['Meera Explains', 'हँसी घर 😂 Official', 'Ledger School', 'B-Sides', 'Kettle Science – In Five Minutes', 'Nukkad Desk', 'கடற்கரை Kadarkarai 📰 தமிழ் செய்திகள் 24x7'] },
  ],
  articles: [
    // [domain, title, excerpt]; titles go up to the 300-character cap.
    ['blogs.cityledger.ledgertimes.example', 'Why India’s Monsoon Forecasting Models Keep Missing the Mark: An In-Depth Look at the IMD’s Ensemble Prediction System, Its Data Gaps Across the Western Ghats, the Role of Ocean–Atmosphere Coupling, and What Farmers in Vidarbha, Marathwada and North Karnataka Say They Actually Need From the Forecasts'.slice(0, 300), 'Long read'],
    ['subahkikhabar.ledgertimes.example', 'नगर निगम ने कहा: डिजिटल सेवाओं के अगले चरण में हर वार्ड तक तेज़ इंटरनेट, ई-गवर्नेंस और ऑनलाइन शिक्षा पहुँचाना निगम की सबसे बड़ी प्राथमिकता है', 'हिंदी'],
    ['tamil.newsdesk18.example', 'சென்னையில் கனமழை: பள்ளிகள் மற்றும் கல்லூரிகளுக்கு நாளை விடுமுறை அறிவிப்பு — மாவட்ட ஆட்சியர் உத்தரவு', 'தமிழ்'],
    ['the-desk-daily-briefing-on-indian-startups.newsletter.example', 'The Desk: ₹1,20,000 crore and counting', 'Startups'],
    ['xn--i1b6b1a6a2e.xn--h2brj9c', 'संगठन', ''],
    ['m.marketledger.ledgertimes.example', 'Sensex, Nifty end lower as FIIs pull out ₹4,812 crore; IT and banking stocks drag', 'Markets'],
    ['t.co', '', ''],
    ['thecoastalpost.example', 'High Court reserves verdict in lake encroachment case', 'Law'],
    ['peninsulaexpress.example', 'Explained: what the new data protection rules mean for you', 'Explained'],
    ['longscroll.example', 'A Bengaluru lake, a builder and twelve years of court dates', 'Cities'],
    ['ledgermint.example', 'UPI crosses 20 billion transactions in a month', 'Payments'],
    ['en.wikipedia.org', 'List of districts of Tamil Nadu', ''],
  ],
  // Visible when a page has no title: the URL itself, up to the 4,096-character cap.
  longUrl: `https://epaper.thecoastalbusinessline.example/Home/ShareArticle?OrgId=GB7A1C2D3E4F&imageview=0&standalone=1&device=mobile&utm_source=whatsapp&utm_medium=social&utm_campaign=morning_brief_${'x'.repeat(10)}/${'section-economy-agri-business-commodities-and-markets-daily-edition-chennai'.repeat(4)}`,
  blockedFilters: ['quietFeed.x.promotedAndSuggestedAccountsInHomeTimeline', 'quietFeed.instagram.suggestedReelsFromAccountsYouDontFollow', 'xAds', 'quietFeed.youtube.shorts'],
  itemTexts: [
    'Breaking: heavy rain in Chennai, schools shut tomorrow. Stay safe everyone 🙏🌧️ #ChennaiRains',
    'नगर निगम ने आज शहर में डिजिटल सेवाओं के अगले चरण की घोषणा की। '.repeat(20),
    'சென்னையில் கனமழை காரணமாக பள்ளிகளுக்கு விடுமுறை. '.repeat(30),
    'Thread 🧵 (1/27): everything I learnt building a fintech in Bengaluru, with numbers.\n\n'.repeat(40).slice(0, 4000),
    'ok',
    '<script>alert(1)</script> &amp; **bold**',
  ],
  topics: [
    'indian constitutional law and supreme court judgments', 'monsoon', 'startups', 'cricket', 'ai', 'tamil cinema',
    'राजनीति', 'personal finance (mutual funds, sips, tax regime choices)', 'urban transport', 'x',
  ],
  token: 'GitHub Action: nightly export of my reading history to the personal knowledge base'.slice(0, 80),
  listSource: 'Lin et al. 2023 news-domain quality ratings (pc1, normalised 0–1), Indian outlets add'.slice(0, 80),
  narrative:
    'Most of your week went to feeds you didn’t choose: 71% of feed items arrived from For you, Reels and YouTube Home, and the longest session (3 h 12 min, Thursday night on 📱 Amma’s phone) started at 23:47. You finished 1 long read (the IMD forecasting piece on blogs.cityledger.ledgertimes.example) and opened 14. सबसे ज़्यादा समय x.com पर गया. Tamil news (tamil.newsdesk18.example) went up during the Chennai rains.',
  question: 'The late-night sessions started on the phone every time: is that the device you want to put away after 23:00, or the app?',
};

function rng(seed = 7) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

/** POST/PUT/GET through the dashboard API with the same Origin the browser would send. */
function client(base, cookie) {
  // Worst-case data is for a local dev server only: never seed a real deployment.
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) throw new Error(`seed-worst refuses non-local server ${base}`);
  const headers = { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) };
  return async (path, method = 'POST', body = {}, extra = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...headers, ...extra }, body: method === 'GET' ? undefined : JSON.stringify(body) });
    const t = await r.text();
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      j = t;
    }
    if (!r.ok && !extra.allowFail) throw new Error(`${method} ${path} → ${r.status}: ${t.slice(0, 300)}`);
    return j;
  };
}

async function pairDevice(api, d) {
  const pc = await api('/api/pairing-codes', 'POST', { device_name: d.name });
  const pair = await api('/pair', 'POST', { code: pc.code, device_id: d.id, device_name: d.reported });
  if (!pair.token) throw new Error(`pairing failed: ${JSON.stringify(pair)}`);
  return pair.token;
}

async function ingest(api, token, records) {
  let rejected = 0;
  for (let i = 0; i < records.length; i += 400) {
    const r = await api('/ingest', 'POST', { records: records.slice(i, i + 400), sent_at: Date.now() }, { Authorization: `Bearer ${token}` });
    rejected += r.rejected?.length ?? 0;
  }
  return rejected;
}

function base(d) {
  return { schema_version: 1, collector_version: d.collector, device_id: d.id, tz: d.tz, utc_offset_min: d.utc_offset_min };
}

/** Thousands of feed items a week across four platforms and five devices, plus the longest values everywhere. */
export async function seedWorst({ base: BASE, cookie, sql }) {
  const api = client(BASE, cookie);
  const W = WORST;
  const rand = rng(11);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let seq = 0;
  const rid = (p) => `01WRST${p}${String(++seq).padStart(18, '0')}`;

  await api('/api/settings', 'PUT', {
    home_tz: 'Asia/Kolkata',
    topics: W.topics,
    goals: {
      more_of: W.topics.slice(0, 6),
      less_of: ['cricket', 'राजनीति', 'x'],
      targets: [
        { kind: 'domain_minutes_per_day', domain: 'the-desk-daily-briefing-on-indian-startups.newsletter.example', op: '>=', value: 45 },
        { kind: 'domain_minutes_per_day', domain: 'x.com', op: '<=', value: 1 },
        { kind: 'category_minutes_per_day', category: 'entertainment', op: '<=', value: 1440 },
        { kind: 'long_reads_per_week', op: '>=', value: 1000 },
        { kind: 'chosen_share', op: '>=', value: 0.6 },
        { kind: 'checks_per_day', op: '<=', value: 1000 },
        { kind: 'no_feeds_before', hour: 10 },
      ],
    },
    exclusions: {
      extra_hosts: ['netbanking.hdfcbank.com', 'onlinesbi.sbi', 'retail.onlinesbi.sbi', 'incometax.gov.in', 'eportal.incometax.gov.in', 'uidai.gov.in', 'myaadhaar.uidai.gov.in', 'digilocker.gov.in', 'web.whatsapp.com', 'mail.zoho.in', 'practo.com', 'apollo247.com', 'paytm.com', 'phonepe.com', 'groww.in', 'kite.zerodha.com', 'console.zerodha.com', 'coin.zerodha.com', 'policybazaar.com', 'irctc.co.in', 'www.irctc.co.in'],
      allowed_hosts: ['docs.google.com'],
    },
    text_policy: {
      default: 'title_only',
      domains: { 'x.com': 'full', 'instagram.com': 'full', 'blogs.cityledger.ledgertimes.example': 'full', 'the-desk-daily-briefing-on-indian-startups.newsletter.example': 'none', 'm.youtube.com': 'title_only' },
    },
    rules: [
      { domain: 'cityledger.ledgertimes.example', category: 'news', topics: ['monsoon'] },
      { domain: 'subahkikhabar.ledgertimes.example', category: 'news', topics: ['राजनीति'] },
      { domain: 'tamil.newsdesk18.example', category: 'news', topics: ['monsoon', 'tamil cinema'] },
      { domain: 'm.marketledger.ledgertimes.example', category: 'finance', topics: ['personal finance (mutual funds, sips, tax regime choices)'] },
      { domain: 'thecoastalpost.example', category: 'news', topics: ['indian constitutional law and supreme court judgments'] },
      { domain: 'peninsulaexpress.example', category: 'news' },
      { domain: 'longscroll.example', category: 'news', topics: ['urban transport'] },
      { domain: 'ledgermint.example', category: 'business', topics: ['startups'] },
      { domain: 'the-desk-daily-briefing-on-indian-startups.newsletter.example', category: 'business', topics: ['startups'] },
      { domain: 'x.com', category: 'social' },
      { domain: 'instagram.com', category: 'social' },
      { domain: 'm.youtube.com', category: 'entertainment' },
    ],
  });

  const tokens = {};
  for (const d of W.devices) tokens[d.id] = await pairDevice(api, d);

  const now = Date.now();
  const records = Object.fromEntries(W.devices.map((d) => [d.id, []]));
  // Five weeks for a baseline; the current week is the heavy one (thousands of items).
  for (let day = 34; day >= 0; day--) {
    const heavy = day < 7;
    const sessions = heavy ? 24 : 6;
    for (let s = 0; s < sessions; s++) {
      const d = W.devices[s % W.devices.length];
      const hour = pick([6, 7, 8, 9, 12, 13, 18, 20, 21, 22, 23, 0, 1, 2]);
      const dayStart = now - day * DAY - ((now - day * DAY + 330 * 60000) % DAY);
      const t0 = dayStart + hour * 3_600_000 + Math.floor(rand() * 55) * 60_000;
      if (t0 > now - 30 * 60_000 || t0 < now - 35 * DAY) continue;
      const b = base(d);
      if (rand() < 0.7) {
        const f = W.feeds[s % W.feeds.length];
        const [surface, arrival] = pick(f.surfaces);
        const engaged = (5 + Math.floor(rand() * (heavy ? 180 : 30))) * 60_000;
        const v = rid('V');
        records[d.id].push({ ...b, type: 'visit', id: v, source: 'extension', url: `https://${f.domain}/`, domain: f.domain, title: f.domain, excerpt: '', word_count: 0, page_type: 'feed', surface, arrival, started_at: t0, last_heartbeat_at: t0 + engaged, open_ms: engaged + 60_000, engaged_ms: engaged, max_scroll_pct: 100, read_state: 'n/a', blocker_active: true, feed_mode: 'normal' });
        const n = heavy ? 60 + Math.floor(rand() * 60) : 10;
        for (let i = 0; i < n; i++) {
          const blocked = rand() < 0.12;
          records[d.id].push({ ...b, type: 'item', id: rid('I'), visit_id: v, platform: f.platform, platform_item_id: `18${String(seq).padStart(17, '0')}`, kind: blocked ? pick(['ad', 'suggested_post', 'suggested_account']) : pick(['post', 'post', 'repost', 'link', 'video']), author: pick(f.authors), text: blocked ? '' : pick(W.itemTexts), first_seen_at: Math.min(t0 + i * 7_000, now - 60_000), dwell_ms: blocked ? 0 : Math.floor(rand() * 40_000), max_visible_pct: 100, action: rand() < 0.05 ? 'like' : 'none', arrival, ...(blocked ? { blocked_by: pick(W.blockedFilters) } : {}) });
          // Some posts saved with Quiet Feed's Save (Bookmarks page): a link on the platform's own site, or none.
          const last = records[d.id][records[d.id].length - 1];
          if (!blocked && f.platform !== 'hn' && rand() < 0.08) Object.assign(last, { action: 'save', saved_at: Math.min(last.first_seen_at + 5_000, now - 30_000), ...(rand() < 0.8 ? { url: f.platform === 'x' ? `https://x.com/${last.author}/status/${last.platform_item_id}` : `https://www.instagram.com/p/C${last.platform_item_id.slice(-10)}/` } : {}) });
        }
        records[d.id].push({ ...b, type: 'focus_span', id: rid('S'), visit_id: v, started_at: t0, ended_at: t0 + engaged, kind: 'focused' });
        if (heavy && rand() < 0.3) records[d.id].push({ ...b, type: 'focus_span', id: rid('S'), visit_id: v, started_at: t0, ended_at: t0 + 40 * 60_000, kind: 'media' });
      } else {
        const [domain, title, excerpt] = pick(W.articles);
        const engaged = (1 + Math.floor(rand() * 40)) * 60_000;
        const scroll = Math.floor(rand() * 101);
        const noTitle = domain === 't.co';
        records[d.id].push({ ...b, type: 'visit', id: rid('V'), source: 'extension', url: noTitle ? W.longUrl : `https://${domain}/article/${seq}`, domain: noTitle ? 'epaper.thecoastalbusinessline.example' : domain, title, excerpt, word_count: 600 + Math.floor(rand() * 9000), page_type: 'article', arrival: pick(['chosen', 'served', 'unknown', 'redirect_blocked']), started_at: t0, last_heartbeat_at: t0 + engaged, open_ms: engaged, engaged_ms: engaged, max_scroll_pct: scroll, read_state: scroll > 80 ? 'read' : scroll > 40 ? 'partial' : 'skim', blocker_active: false, feed_mode: 'normal', published_at: new Date(t0 - pick([1, 30, 900]) * DAY).toISOString() });
      }
    }
  }
  // Sixty-plus distinct sites (the Sources page shows 60) so the table is full.
  for (let i = 0; i < 70; i++) {
    const d = W.devices[i % 2];
    const t0 = now - (2 + (i % 5)) * DAY + i * 60_000;
    const domain = `${['news', 'blog', 'epaper', 'm', 'www2', 'hindi', 'tamil'][i % 7]}.regional-outlet-${i}.co.in`;
    records[d.id].push({ ...base(d), type: 'visit', id: rid('V'), source: 'extension', url: `https://${domain}/`, domain, title: `Regional outlet ${i}`, excerpt: '', word_count: 300, page_type: 'other', arrival: 'chosen', started_at: t0, last_heartbeat_at: t0 + 60_000, open_ms: 60_000, engaged_ms: 60_000 - i * 500, max_scroll_pct: 10, read_state: 'n/a', blocker_active: false, feed_mode: 'normal' });
  }
  let rejected = 0;
  let sent = 0;
  for (const d of W.devices) {
    rejected += await ingest(api, tokens[d.id], records[d.id]);
    sent += records[d.id].length;
  }
  // Ingest errors with realistic reasons (Health page).
  const bad = W.devices[0];
  await ingest(api, tokens[bad.id], [
    { ...base(bad), type: 'item', id: rid('E'), visit_id: 'x', platform: 'x', platform_item_id: '1', kind: 'post', author: 'a'.repeat(201), first_seen_at: now - DAY, dwell_ms: 1, max_visible_pct: 1, arrival: 'served' },
    { ...base(bad), type: 'item', id: rid('E'), visit_id: 'x', platform: 'x', platform_item_id: '2', kind: 'sponsored_story_carousel', first_seen_at: now - DAY, dwell_ms: 1, max_visible_pct: 1, arrival: 'served' },
    { ...base(bad), type: 'item', id: rid('E'), visit_id: 'x', platform: 'x', platform_item_id: '3', kind: 'post', text: 'x'.repeat(4001), first_seen_at: now - DAY, dwell_ms: 1, max_visible_pct: 1, arrival: 'served' },
    { ...base(bad), type: 'focus_span', id: rid('E'), started_at: now + 9 * DAY, ended_at: now + 9 * DAY, kind: 'focused' },
  ]);

  // Tags and categories from the dashboard.
  for (const [t, v] of [['blogs.cityledger.ledgertimes.example', true], ['x.com', false], ['the-desk-daily-briefing-on-indian-startups.newsletter.example', true], ['m.youtube.com', false]]) await api('/api/tags', 'POST', { target_type: 'domain', target: t, valued: v });
  for (const [t, v] of [['instagram:bengaluru.street.food.walks.in', true], ['x:monsoon_desk_in', false], ['youtube:கடற்கரை Kadarkarai 📰 தமிழ் செய்திகள் 24x7', true]]) await api('/api/tags', 'POST', { target_type: 'account', target: t, valued: v }, { allowFail: true });
  await api('/api/labels', 'POST', { target_type: 'domain', target: 'xn--i1b6b1a6a2e.xn--h2brj9c', category: 'entertainment' });

  // A script token at the name cap, and one revoked.
  await api('/api/tokens', 'POST', { name: W.token });
  const t2 = await api('/api/tokens', 'POST', { name: 'iPad' });
  if (t2?.id) await api(`/api/tokens/${t2.id}`, 'DELETE', {}, { allowFail: true });

  // A quality list with a long source name.
  await api('/api/lists/import', 'POST', { source: W.listSource, csv: 'thecoastalpost.example,0.82\npeninsulaexpress.example,0.79\nlongscroll.example,0.77\nledgermint.example,0.8\nsubahkikhabar.ledgertimes.example,0.55\ntamil.newsdesk18.example,0.5' });

  // Forget an account and a long domain (Recent deletions).
  await api('/api/forget', 'POST', { target_type: 'account', target: 'instagram:the.mumbai.chai.diaries.daily' });
  await api('/api/forget', 'POST', { target_type: 'domain', target: 'news.regional-outlet-0.co.in', stop_recording: false });

  for (const job of ['rules', 'daily', 'weekly']) await api(`/api/jobs/${job}`, 'POST', {}, { allowFail: true });

  // What the AI would have written: the narrative and a few label batches. Through D1, not markup.
  if (sql) {
    const ws = weekStartIST(now);
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    await sql(`INSERT INTO weekly_summary (week_start, computed_at, complete, panels, narrative, question) VALUES (${q(ws)}, ${now}, 0, '{}', ${q(W.narrative)}, ${q(W.question)})
      ON CONFLICT(week_start) DO UPDATE SET narrative = excluded.narrative, question = excluded.question;
      INSERT INTO ai_batch (anthropic_id, model, status, request_count, submitted_at, ended_at, succeeded, errored, expired, refused, cost_usd, kind, error) VALUES
        ('msgbatch_01', 'claude-haiku-4-5', 'ended', 12840, ${now - 2 * DAY}, ${now - DAY}, 12611, 129, 64, 36, 1234.56, 'nightly', NULL),
        ('msgbatch_02', 'claude-haiku-4-5', 'failed', 1, ${now - DAY}, NULL, 0, 0, 0, 0, 0, 'retry', 'invalid_request_error: messages.0.content.0.text: text content blocks must contain non-whitespace text (request req_011CWXyZabcdEFGHijklMNOP)'),
        ('msgbatch_03', 'claude-haiku-4-5', 'submitted', 1, ${now - 3600_000}, NULL, 0, 0, 0, 0, 0, 'nightly', NULL);
      INSERT INTO ai_usage (at, month, purpose, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, usd, ref) VALUES (${now - DAY}, ${q(new Date(now + 330 * 60000).toISOString().slice(0, 7))}, 'label', 'claude-haiku-4-5', 1, 1, 0, 0, 4.99, 'seed');
      INSERT OR IGNORE INTO canary_alert (platform, day, metric, value, median, created_at, emailed_at) VALUES ('instagram', ${q(new Date(now + 330 * 60000 - DAY).toISOString().slice(0, 10))}, 'items_per_feed_minute', 0.04, 11.73, ${now - DAY}, ${now - DAY}), ('m.youtube.com', ${q(new Date(now + 330 * 60000 - DAY).toISOString().slice(0, 10))}, 'known_surface_share', 0.12, 0.97, ${now - DAY}, NULL);`);
  }
  return { sent, rejected };
}

/** Exactly one of everything: plurals ("1 sessions"), "of 1", single bars. Home time zone left at UTC. */
export async function seedOne({ base: BASE, cookie }) {
  const api = client(BASE, cookie);
  const d = { id: '01ONEDEVICE000000000000000', name: 'Pixel 8a', reported: 'Pixel 8a', tz: 'Asia/Kolkata', utc_offset_min: 330, collector: '0.1.7' };
  const token = await pairDevice(api, d);
  const now = Date.now();
  const t0 = now - 3 * 3_600_000;
  const b = base(d);
  const records = [
    { ...b, type: 'visit', id: '01ONEVISITFEED000000000000', source: 'extension', url: 'https://x.com/', domain: 'x.com', title: 'x.com', excerpt: '', word_count: 0, page_type: 'feed', surface: 'x:following', arrival: 'chosen', started_at: t0, last_heartbeat_at: t0 + 60_000, open_ms: 60_000, engaged_ms: 60_000, max_scroll_pct: 100, read_state: 'n/a', blocker_active: false, feed_mode: 'normal' },
    { ...b, type: 'item', id: '01ONEITEM00000000000000000', visit_id: '01ONEVISITFEED000000000000', platform: 'x', platform_item_id: '1', kind: 'post', author: 'MeeraWritesNow', text: 'One post.', first_seen_at: t0 + 1000, dwell_ms: 4000, max_visible_pct: 100, action: 'save', saved_at: t0 + 3000, url: 'https://x.com/MeeraWritesNow/status/1', arrival: 'chosen' },
    { ...b, type: 'focus_span', id: '01ONESPAN00000000000000000', visit_id: '01ONEVISITFEED000000000000', started_at: t0, ended_at: t0 + 60_000, kind: 'focused' },
    { ...b, type: 'visit', id: '01ONEVISITART0000000000000', source: 'extension', url: 'https://thecoastalpost.example/a/1', domain: 'thecoastalpost.example', title: 'One long read', excerpt: 'One.', word_count: 3000, page_type: 'article', arrival: 'chosen', started_at: t0 + 120_000, last_heartbeat_at: t0 + 1_020_000, open_ms: 900_000, engaged_ms: 900_000, max_scroll_pct: 100, read_state: 'read', blocker_active: false, feed_mode: 'normal', published_at: new Date(t0 - 3_600_000).toISOString() },
  ];
  await ingest(api, token, records);
  await api('/api/settings', 'PUT', { goals: { more_of: ['cricket'], less_of: [], targets: [{ kind: 'long_reads_per_week', op: '>=', value: 1 }] }, rules: [{ domain: 'thecoastalpost.example', category: 'news', topics: ['cricket'] }], topics: ['cricket'] });
  await api('/api/lists/import', 'POST', { source: 'one', csv: 'thecoastalpost.example,0.8' });
  for (const job of ['rules', 'daily']) await api(`/api/jobs/${job}`, 'POST', {}, { allowFail: true });
  return { sent: records.length, rejected: 0 };
}

function weekStartIST(now) {
  const local = new Date(now + 330 * 60000);
  const dow = (local.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - dow)).toISOString().slice(0, 10);
}
