// Starts a fresh local server (own D1/KV state under .wrangler/e2e), applies migrations, runs e2e.mjs and
// client-sdk.mjs against it, then stops it. Uses .dev.vars (copied from .dev.vars.example when missing).
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const persist = join(root, '.wrangler', 'e2e');
const BASE = 'http://localhost:8787';
if (!existsSync(join(root, '.dev.vars'))) copyFileSync(join(root, '.dev.vars.example'), join(root, '.dev.vars'));
rmSync(persist, { recursive: true, force: true });

const wrangler = join(root, 'node_modules', '.bin', 'wrangler');
const mig = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persist], { cwd: root, encoding: 'utf8' });
if (mig.status !== 0) {
  console.error(mig.stdout, mig.stderr);
  process.exit(1);
}

const dev = spawn(wrangler, ['dev', '--port', '8787', '--local-upstream', 'localhost:8787', '--persist-to', persist, '--show-interactive-dev-session=false'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
dev.stdout.on('data', (d) => (log += d));
dev.stderr.on('data', (d) => (log += d));
const stop = () => dev.kill('SIGTERM');
process.on('exit', stop);

const deadline = Date.now() + 60_000;
for (;;) {
  try {
    const r = await fetch(`${BASE}/`, { redirect: 'manual' });
    if (r.status === 302) break;
  } catch {}
  if (Date.now() > deadline) {
    console.error('wrangler dev did not start:\n' + log);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}

let failed = 0;
for (const script of ['e2e.mjs', 'client-sdk.mjs']) {
  console.log(`\n=== ${script}`);
  const r = spawnSync(process.execPath, [join(root, 'scripts', script)], { cwd: root, stdio: 'inherit', env: { ...process.env, BASE } });
  if (r.status !== 0) failed++;
}
stop();
if (failed && process.env.E2E_LOG) console.error(log);
process.exit(failed ? 1 : 0);
