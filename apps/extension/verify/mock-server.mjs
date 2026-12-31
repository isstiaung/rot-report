// Local mock of the device API (spec/api.md) for verify.mjs: /pair, /ingest, /settings (ETag),
// /definitions/*, /tags. Records are merged per spec/records.md keys so the checks see final state.
// Run alone: node verify/mock-server.mjs [port]
import http from 'node:http';

export const PAIR_CODE = 'ABCDE-12345';
export const TOKEN = 'idt_mock_token_0123456789';

export function startMockServer(port = 0) {
  const state = {
    calls: [],
    /** merge key → latest record */
    records: new Map(),
    batches: 0,
    tags: [],
    revoked: false,
    settings: {
      version: 1,
      thresholds: {},
      exclusions: { extra_hosts: ['example.org'], allowed_hosts: [] },
      text_policy: { default: 'title_only', domains: {} },
      caps: { item_text: 4000, excerpt: 500, title: 300 },
      tombstones: [],
      client_updates: { extension: { latest: '9.9.9', url: 'https://example.com/releases' } },
    },
  };
  const etag = () => `"v${state.settings.version}"`;
  const key = (r) => (r.type === 'item' ? `item:${r.visit_id}|${r.platform}|${r.platform_item_id}` : `${r.type}:${r.id}`);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const auth = req.headers.authorization ?? '';
    state.calls.push({ method: req.method, path: url.pathname, auth, at: Date.now(), bytes: raw.length });
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const authed = () => auth === `Bearer ${TOKEN}` && !state.revoked;

    try {
      if (req.method === 'POST' && url.pathname === '/pair') {
        const body = JSON.parse(raw || '{}');
        const norm = (s) => String(s ?? '').toUpperCase().replace(/-/g, '');
        if (norm(body.code) !== norm(PAIR_CODE)) return send(400, { error: 'invalid_or_expired_code' });
        state.revoked = false; // a fresh pairing gets a working token
        return send(201, { token: TOKEN, token_id: 'tok_1', device_name: body.device_name || 'Mock device' });
      }
      if (req.method === 'POST' && url.pathname === '/ingest') {
        if (!authed()) return send(401, { error: 'unauthorized' });
        if (raw.length > 1_000_000) return send(413, { error: 'too_large' });
        const { records = [] } = JSON.parse(raw);
        if (records.length > 500) return send(413, { error: 'too_many_records' });
        state.batches++;
        const rejected = [];
        for (const r of records) {
          if (!['visit', 'item', 'focus_span'].includes(r.type) || r.schema_version !== 1) {
            rejected.push({ id: r.id, reason: 'invalid' });
            continue;
          }
          state.records.set(key(r), r);
        }
        return send(200, { accepted: records.length - rejected.length, rejected });
      }
      if (req.method === 'GET' && url.pathname === '/settings') {
        if (!authed()) return send(401, { error: 'unauthorized' });
        if (req.headers['if-none-match'] === etag()) {
          res.writeHead(304, { etag: etag() });
          return res.end();
        }
        return send(200, state.settings, { etag: etag() });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/definitions/')) {
        if (!authed()) return send(401, { error: 'unauthorized' });
        // Nothing published on the mock: the extension must fall back to its bundled definitions.
        return send(404, { error: 'not_found' });
      }
      if (req.method === 'POST' && url.pathname === '/tags') {
        if (!authed()) return send(401, { error: 'unauthorized' });
        state.tags.push(JSON.parse(raw));
        return send(200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/app/devices') {
        // The dashboard's "Pair this browser" button, as apps/server/src/dashboard.ts renders it.
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><title>devices</title><button id="here">Pair this browser</button><div id="rr-pair-offer" hidden></div>
<script>document.getElementById('here').onclick=()=>{const o=document.getElementById('rr-pair-offer');o.dataset.code='${PAIR_CODE}';o.dataset.name='One click';document.dispatchEvent(new CustomEvent('rotreport:pair-offer'))}
// ?unasked: the page raises the offer by itself a moment after loading, with no click, as a hostile page would.
if(location.search==='?unasked')setTimeout(()=>{const o=document.getElementById('rr-pair-offer');o.dataset.code='SCRPT-00000';document.dispatchEvent(new CustomEvent("rotreport:pair-offer"))},1200)</script>`);
      }
      if (req.method === 'GET' && url.pathname === '/app') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<!doctype html><title>dashboard</title><h1>mock dashboard</h1>');
      }
      return send(404, { error: 'not_found' });
    } catch (e) {
      return send(500, { error: 'server_error', description: String(e) });
    }
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: p } = server.address();
      resolve({ url: `http://127.0.0.1:${p}`, state, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startMockServer(Number(process.argv[2] ?? 8787));
  console.log(`mock server on ${s.url} (pairing code ${PAIR_CODE})`);
}
