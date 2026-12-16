#!/usr/bin/env node
// Create the Ed25519 key that signs published site definitions (spec/signing.md).
//   node scripts/definitions/keys-create.mjs [--key <path>] [--public-out <path>]
// Private key: PKCS#8 PEM, 0600, default ~/.config/rotreport/definitions-signing.key. Never overwritten.
// Public key: raw 32 bytes, base64 -> sites/definitions-public-key.txt (commit this) and core's generated constant.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_KEY_PATH, PLACEHOLDER, PUBLIC_KEY_FILE, REPO, newKeyPair } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const keyPath = opt('--key', DEFAULT_KEY_PATH);
const publicOut = opt('--public-out', PUBLIC_KEY_FILE);

if (existsSync(keyPath)) {
  console.error(`Refusing to overwrite ${keyPath}. Move it away first if you really mean to replace the signing key\n(every device then needs a build with the new public key).`);
  process.exit(1);
}
if (publicOut === PUBLIC_KEY_FILE && existsSync(publicOut)) {
  const cur = readFileSync(publicOut, 'utf8').trim();
  if (cur && cur !== PLACEHOLDER && !args.includes('--force-public')) {
    console.error(`${publicOut} already holds a real public key (${cur}).\nIf the private key for it is lost, pass --force-public to replace it.`);
    process.exit(1);
  }
}
const { privatePem, publicB64 } = newKeyPair();
mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
writeFileSync(keyPath, privatePem, { mode: 0o600, flag: 'wx' });
chmodSync(keyPath, 0o600);
writeFileSync(publicOut, `${publicB64}\n`);
if (publicOut === PUBLIC_KEY_FILE) {
  writeFileSync(
    join(REPO, 'packages/core/src/definitions-public-key.ts'),
    `// Generated from sites/definitions-public-key.txt by \`npm run build -w @info-diet/core\`\n// (and by scripts/definitions/keys-create.mjs). Do not edit by hand.\nexport const DEFINITIONS_PUBLIC_KEY = '${publicB64}';\n`,
  );
}
console.log(`private key: ${keyPath} (0600, keep it off the repo and back it up)`);
console.log(`public key:  ${publicOut}\n             ${publicB64}`);
