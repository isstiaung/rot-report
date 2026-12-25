// Builds dist/collector.iife.js (global RotReportCollector) and regenerates src/definitions-public-key.ts
// from sites/definitions-public-key.txt. RELEASE=1 refuses to build with the placeholder key.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPublicKeys, writePublicKeyTs } from './public-keys.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '..');
const keyFile = resolve(core, '../../sites/definitions-public-key.txt');
const keyTs = resolve(core, 'src/definitions-public-key.ts');

const keys = readPublicKeys();
const placeholder = keys.placeholder;
if (placeholder && process.env.RELEASE === '1') {
  console.error(`
ERROR: sites/definitions-public-key.txt still holds the placeholder.
A release build must bundle the real definitions public key, or remote site updates can never verify.

  1. npm run keys:create          (or: node scripts/definitions/keys-create.mjs)
     -> private key at ~/.config/rotreport/definitions-signing.key (0600, never commit it)
     -> public key written to sites/definitions-public-key.txt
  2. commit sites/definitions-public-key.txt
  3. RELEASE=1 npm run build -w @rot-report/core
`);
  process.exit(1);
}
if (placeholder) console.warn('warning: definitions public key is the placeholder (dev build; remote definitions will be rejected)');
if (keys.bad.length) {
  console.error(`ERROR: not a base64 raw Ed25519 public key (44 chars): ${keys.bad.join(', ')}`);
  process.exit(1);
}
if (!placeholder && !keys.next && process.env.RELEASE === '1') console.warn('warning: no next key (sites/definitions-public-key-next.txt); losing the signing key would need a reinstall everywhere. npm run keys:create -- --next');
writePublicKeyTs(keys);

mkdirSync(resolve(core, 'dist'), { recursive: true });
const outfile = resolve(core, 'dist/collector.iife.js');
await build({
  entryPoints: [resolve(core, 'src/iife.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'RotReportCollector',
  minify: true,
  target: ['chrome90', 'safari15'],
  outfile,
  legalComments: 'none',
  logLevel: 'warning',
});
const size = statSync(outfile).size;
console.log(`dist/collector.iife.js  ${(size / 1024).toFixed(1)} KiB${placeholder ? '  (placeholder key)' : ''}`);
