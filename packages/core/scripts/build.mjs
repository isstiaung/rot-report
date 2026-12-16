// Builds dist/collector.iife.js (global RotReportCollector) and regenerates src/definitions-public-key.ts
// from sites/definitions-public-key.txt. RELEASE=1 refuses to build with the placeholder key.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const core = resolve(here, '..');
const keyFile = resolve(core, '../../sites/definitions-public-key.txt');
const keyTs = resolve(core, 'src/definitions-public-key.ts');

const key = readFileSync(keyFile, 'utf8').trim();
const placeholder = !key || key === 'REPLACE_WITH_PUBLIC_KEY';
if (placeholder && process.env.RELEASE === '1') {
  console.error(`
ERROR: sites/definitions-public-key.txt still holds the placeholder.
A release build must bundle the real definitions public key, or remote site updates can never verify.

  1. npm run keys:create          (or: node scripts/definitions/keys-create.mjs)
     -> private key at ~/.config/rotreport/definitions-signing.key (0600, never commit it)
     -> public key written to sites/definitions-public-key.txt
  2. commit sites/definitions-public-key.txt
  3. RELEASE=1 npm run build -w @info-diet/core
`);
  process.exit(1);
}
if (placeholder) console.warn('warning: definitions public key is the placeholder (dev build; remote definitions will be rejected)');
if (!placeholder && !/^[A-Za-z0-9+/]{43}=$/.test(key)) {
  console.error('ERROR: sites/definitions-public-key.txt is not a base64 raw Ed25519 public key (44 chars).');
  process.exit(1);
}

const ts = `// Generated from sites/definitions-public-key.txt by \`npm run build -w @info-diet/core\`
// (and by scripts/definitions/keys-create.mjs). Do not edit by hand.
export const DEFINITIONS_PUBLIC_KEY = '${key}';
`;
if (readFileSync(keyTs, 'utf8') !== ts) writeFileSync(keyTs, ts);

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
