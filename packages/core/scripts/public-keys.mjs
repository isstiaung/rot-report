// Reads sites/definitions-public-key.txt (current) and sites/definitions-public-key-next.txt (optional, the key
// that takes over if the current private key is lost) and writes core's generated constants. Used by the core
// build and by scripts/definitions/keys-create.mjs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const core = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const KEY_FILE = resolve(core, '../../sites/definitions-public-key.txt');
export const NEXT_KEY_FILE = resolve(core, '../../sites/definitions-public-key-next.txt');
const KEY_TS = resolve(core, 'src/definitions-public-key.ts');
export const PLACEHOLDER = 'REPLACE_WITH_PUBLIC_KEY';
const VALID = /^[A-Za-z0-9+/]{43}=$/;

export function readPublicKeys() {
  const current = readFileSync(KEY_FILE, 'utf8').trim();
  const next = existsSync(NEXT_KEY_FILE) ? readFileSync(NEXT_KEY_FILE, 'utf8').trim() : '';
  const placeholder = !current || current === PLACEHOLDER;
  const bad = [];
  if (!placeholder && !VALID.test(current)) bad.push('sites/definitions-public-key.txt');
  if (next && !VALID.test(next)) bad.push('sites/definitions-public-key-next.txt');
  return { current, next, placeholder, bad };
}

/** Rewrite src/definitions-public-key.ts if it changed. */
export function writePublicKeyTs({ current, next } = readPublicKeys()) {
  const list = [current, next].filter((k) => k && k !== PLACEHOLDER && VALID.test(k));
  const ts = `// Generated from sites/definitions-public-key.txt (+ -next.txt) by \`npm run build -w @rot-report/core\`
// (and by scripts/definitions/keys-create.mjs). Do not edit by hand.
export const DEFINITIONS_PUBLIC_KEY = '${current}';
/** Every key a manifest signature is checked against: the current key, then the next one (spec/signing.md). */
export const DEFINITIONS_PUBLIC_KEYS: readonly string[] = ${JSON.stringify(list)};
`;
  if (!existsSync(KEY_TS) || readFileSync(KEY_TS, 'utf8') !== ts) writeFileSync(KEY_TS, ts);
}
