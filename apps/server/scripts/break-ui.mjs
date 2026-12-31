// Dev-only data toggle for the dashboard (break-ui): Demo / Worst case / Empty / One.
//   npm run break-ui            then open http://localhost:8790/app
// Starts one local `wrangler dev` per dataset (each with its own D1 under .wrangler/break-ui/<state>), seeds it through
// the real API (scripts/seed-demo.mjs, scripts/seed-worst.mjs), and serves them all behind one local proxy that picks
// the dataset from ?data=<state> (remembered in a cookie) and adds a small segmented control at the bottom of every
// page. Nothing here is part of the Worker: it lives in scripts/, the toggle is added by this proxy, and the proxy
// only listens on 127.0.0.1. Production never sees it.
// Env: BREAK_UI_RESEED=1 to wipe and seed again (otherwise existing local state is reused).
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedOne, seedWorst } from './seed-worst.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8790;
const ORIGIN = `http://localhost:${PORT}`;
const STATES = [
  ['demo', 'Demo', 8791],
  ['worst', 'Worst case', 8792],
  ['empty', 'Empty', 8793],
  ['one', 'One', 8794],
];
const wrangler = join(root, 'node_modules', '.bin', 'wrangler');
if (!existsSync(join(root, '.dev.vars'))) copyFileSync(join(root, '.dev.vars.example'), join(root, '.dev.vars'));

const children = [];
process.on('exit', () => children.forEach((c) => c.kill('SIGTERM')));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

const persistOf = (state) => join(root, '.wrangler', 'break-ui', state);
async function start(state, port) {
  const persist = persistOf(state);
  const fresh = process.env.BREAK_UI_RESEED === '1' || !existsSync(persist);
  if (fresh) rmSync(persist, { recursive: true, force: true });
  const mig = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist], { cwd: root, encoding: 'utf8' });
  if (mig.status !== 0) throw new Error(`${state}: migrations failed\n${mig.stdout}${mig.stderr}`);
  const dev = spawn(
    wrangler,
    ['dev', '--port', String(port), '--inspector-port', String(port + 1000), '--local-upstream', `localhost:${PORT}`, '--persist-to', persist, '--var', `PUBLIC_ORIGIN:${ORIGIN}`, '--show-interactive-dev-session=false'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  dev.stdout.on('data', (d) => (log += d));
  dev.stderr.on('data', (d) => (log += d));
  children.push(dev);
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const r = await fetch(`http://localhost:${port}/`, { redirect: 'manual' });
      if (r.status === 302) break;
    } catch {}
    if (Date.now() > deadline) throw new Error(`${state}: wrangler dev did not start\n${log}`);
    await new Promise((r) => setTimeout(r, 500));
  }
  return { fresh, persist };
}

const sqlFor = (persist) => async (command) => {
  const r = spawnSync(wrangler, ['d1', 'execute', 'DB', '--local', '--persist-to', persist, '--command', command], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`d1 execute failed\n${r.stdout}${r.stderr}`);
};

// ------------------------------------------------------------------------------------------- proxy + toggle

const cookieState = (req) => /(?:^|;\s*)rr_data=([a-z]+)/.exec(req.headers.cookie ?? '')?.[1];
const portOf = (state) => (STATES.find((s) => s[0] === state) ?? STATES[0])[2];

function toggle(url, active) {
  const seg = STATES.map(([id, label]) => {
    const u = new URL(url);
    u.searchParams.set('data', id);
    const on = id === active;
    return `<a href="${u.pathname}${u.search}"${on ? ' aria-current="true"' : ''} style="padding:4px 12px;border-radius:999px;text-decoration:none;color:#111;white-space:nowrap;${on ? 'background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);font-weight:600' : ''}">${label}</a>`;
  }).join('');
  return `<nav aria-label="Dev data (break-ui)" data-break-ui style="position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;gap:2px;padding:3px;background:#d9dce1;border-radius:999px;font:12px/1.4 system-ui,sans-serif;opacity:.95">${seg}</nav>`;
}

function proxy() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, ORIGIN);
    const asked = url.searchParams.get('data');
    const state = STATES.some((s) => s[0] === asked) ? asked : (cookieState(req) ?? 'demo');
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = { ...req.headers };
    delete headers['accept-encoding'];
    delete headers.host;
    let r;
    try {
      r = await fetch(`http://localhost:${portOf(state)}${url.pathname}${url.search}`, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
        redirect: 'manual',
      });
    } catch (e) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      return res.end(`break-ui: ${state} server not reachable: ${e}`);
    }
    const out = {};
    r.headers.forEach((v, k) => {
      if (k !== 'content-length' && k !== 'content-encoding' && k !== 'transfer-encoding') out[k] = v;
    });
    if (asked) out['set-cookie'] = `rr_data=${state}; Path=/; SameSite=Lax`;
    let body = Buffer.from(await r.arrayBuffer());
    if ((r.headers.get('content-type') ?? '').startsWith('text/html')) {
      const html = body.toString('utf8');
      const bar = toggle(url, state);
      body = Buffer.from(html.includes('</body>') ? html.replace('</body>', `${bar}</body>`) : html + bar);
    }
    res.writeHead(r.status, out);
    res.end(body);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)));
}

// ------------------------------------------------------------------------------------------- main

await proxy();
for (const [state, , port] of STATES) {
  const { fresh, persist } = await start(state, port);
  if (!fresh) {
    console.log(`${state}: reusing ${persist}`);
    continue;
  }
  const cookie = `rr_data=${state}`;
  if (state === 'demo') {
    // seed-demo.mjs sends no cookie: the proxy's default dataset is demo. Async: the proxy runs in this process.
    const code = await new Promise((res) => spawn(process.execPath, [join(root, 'scripts', 'seed-demo.mjs'), ORIGIN], { cwd: root, stdio: 'inherit' }).on('exit', res));
    if (code !== 0) throw new Error('seed-demo failed');
  } else if (state === 'worst') {
    console.log('worst:', await seedWorst({ base: ORIGIN, cookie, sql: sqlFor(persist) }));
  } else if (state === 'one') {
    console.log('one:', await seedOne({ base: ORIGIN, cookie }));
  }
}
console.log(`\nbreak-ui: ${ORIGIN}/app  (?data=${STATES.map((s) => s[0]).join('|')}; Ctrl-C to stop)`);
