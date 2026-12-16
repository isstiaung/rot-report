#!/usr/bin/env node
// Validate every sites/*/site.json, hash the exact bytes, sign the canonical manifest (spec/signing.md).
//   node scripts/definitions/build-manifest.mjs [--key <path>] [--out <dir>]
// Writes <out>/manifest.json and <out>/<id>.json (default out: dist/definitions, gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_KEY_PATH, NEXT_PUBLIC_KEY_FILE, PUBLIC_KEY_FILE, PLACEHOLDER, REPO, buildManifest, publicFromPrivatePem, readPrivateKey } from './lib.mjs';
import { existsSync, readFileSync } from 'node:fs';

export function run(argv = process.argv.slice(2)) {
  const opt = (name, fallback) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const privatePem = readPrivateKey(opt('--key', DEFAULT_KEY_PATH));
  const pub = publicFromPrivatePem(privatePem);
  const bundled = readFileSync(PUBLIC_KEY_FILE, 'utf8').trim();
  const standby = existsSync(NEXT_PUBLIC_KEY_FILE) ? readFileSync(NEXT_PUBLIC_KEY_FILE, 'utf8').trim() : '';
  if (pub === standby) console.warn('note: signing with the NEXT key (sites/definitions-public-key-next.txt). Devices accept it; see spec/signing.md, rotation.');
  else if (bundled !== pub) {
    const why = bundled === PLACEHOLDER ? 'still holds the placeholder' : `holds a different key (${bundled})`;
    console.warn(`warning: sites/definitions-public-key.txt ${why}; devices built from this repo will reject this manifest.`);
  }
  const out = opt('--out', join(REPO, 'dist/definitions'));
  const built = buildManifest({ privatePem });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(built.manifest, null, 2) + '\n');
  for (const f of built.files) writeFileSync(join(out, `${f.id}.json`), f.body);
  return { ...built, out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { manifest, out } = run();
    for (const s of manifest.sites) console.log(`${s.id.padEnd(12)} ${s.version}  ${s.sha256.slice(0, 16)}…  min_core ${s.min_core}`);
    console.log(`signed manifest -> ${out}/manifest.json`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
