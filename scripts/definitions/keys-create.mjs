#!/usr/bin/env node
// Create the Ed25519 key that signs published site definitions (spec/signing.md).
//   node scripts/definitions/keys-create.mjs [--key <path>] [--public-out <path>]
//   node scripts/definitions/keys-create.mjs --next      # the standby key (spec/signing.md, key custody)
// Private key: PKCS#8 PEM, 0600, default ~/.config/rotreport/definitions-signing.key
//   (--next: definitions-signing-next.key). Never overwritten.
// Public key: raw 32 bytes, base64 -> sites/definitions-public-key.txt (--next: -next.txt; commit it) and
//   core's generated constants.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { writePublicKeyTs } from '../../packages/core/scripts/public-keys.mjs';
import { DEFAULT_KEY_PATH, NEXT_KEY_PATH, NEXT_PUBLIC_KEY_FILE, PLACEHOLDER, PUBLIC_KEY_FILE, newKeyPair } from './lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const next = args.includes('--next');
const keyPath = opt('--key', next ? NEXT_KEY_PATH : DEFAULT_KEY_PATH);
const publicOut = opt('--public-out', next ? NEXT_PUBLIC_KEY_FILE : PUBLIC_KEY_FILE);

if (existsSync(keyPath)) {
  console.error(`Refusing to overwrite ${keyPath}. Move it away first if you really mean to replace the signing key\n(every device then needs a build with the new public key).`);
  process.exit(1);
}
if ((publicOut === PUBLIC_KEY_FILE || publicOut === NEXT_PUBLIC_KEY_FILE) && existsSync(publicOut)) {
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
if (publicOut === PUBLIC_KEY_FILE || publicOut === NEXT_PUBLIC_KEY_FILE) writePublicKeyTs();
console.log(`private key: ${keyPath} (0600, keep it off the repo and back it up)`);
console.log(`public key:  ${publicOut}\n             ${publicB64}`);
