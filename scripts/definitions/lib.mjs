// Shared helpers for the site-definition tooling (spec/signing.md). Node ESM, node:crypto only.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// Same validator the collector uses (self-contained TS; Node strips the types).
import { validateDefinition } from '../../packages/core/src/adapter/validate.ts';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const SITES_DIR = join(REPO, 'sites');
export const PUBLIC_KEY_FILE = join(SITES_DIR, 'definitions-public-key.txt');
export const PLACEHOLDER = 'REPLACE_WITH_PUBLIC_KEY';
export const DEFAULT_KEY_PATH = process.env.ROTREPORT_SIGNING_KEY || join(homedir(), '.config', 'rotreport', 'definitions-signing.key');

/** Keys sorted at every level, no whitespace (identical to core's canonicalJson). */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Ed25519 keypair: PKCS#8 PEM private key + raw 32-byte public key as base64. */
export function newKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicB64: rawPublicB64(publicKey) };
}

export function rawPublicB64(publicKey) {
  const jwk = publicKey.export({ format: 'jwk' });
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

export function publicFromPrivatePem(pem) {
  return rawPublicB64(createPublicKey(createPrivateKey(pem)));
}

/** Every sites/<id>/site.json: exact bytes + parsed + validation errors. */
export function readSites(sitesDir = SITES_DIR) {
  return readdirSync(sitesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(sitesDir, d.name, 'site.json')))
    .map((d) => d.name)
    .sort()
    .map((dir) => {
      const path = join(sitesDir, dir, 'site.json');
      const bytes = readFileSync(path);
      let def = null;
      let errors = [];
      try {
        def = JSON.parse(bytes.toString('utf8'));
        const v = validateDefinition(def);
        if (!v.ok) errors = v.errors;
        else if (def.id !== dir) errors = [`id "${def.id}" must equal its folder name "${dir}"`];
      } catch (e) {
        errors = [`not JSON: ${e.message}`];
      }
      return { dir, path, bytes, def, errors };
    });
}

/** Build and sign the manifest. Throws listing every invalid site. */
export function buildManifest({ sitesDir = SITES_DIR, privatePem }) {
  const sites = readSites(sitesDir);
  const bad = sites.filter((s) => s.errors.length);
  if (bad.length) throw new Error(`invalid site definitions:\n${bad.map((s) => `  ${s.dir}: ${s.errors.join('; ')}`).join('\n')}`);
  const entries = sites.map((s) => ({ id: s.def.id, version: s.def.version, sha256: sha256Hex(s.bytes), min_core: s.def.min_core }));
  const signature = sign(null, Buffer.from(canonicalJson(entries), 'utf8'), createPrivateKey(privatePem)).toString('base64');
  return { manifest: { sites: entries, signature }, files: sites.map((s) => ({ id: s.def.id, version: s.def.version, sha256: sha256Hex(s.bytes), min_core: s.def.min_core, body: s.bytes.toString('utf8') })) };
}

export function readPrivateKey(path = DEFAULT_KEY_PATH) {
  if (!existsSync(path)) throw new Error(`no signing key at ${path}. Create one with: npm run keys:create (node scripts/definitions/keys-create.mjs)`);
  return readFileSync(path, 'utf8');
}

const sqlString = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** Upsert SQL for D1: one row per site in `definition`, the manifest in `definition_manifest` (id = 1). */
export function publishSql({ manifest, files }, now = Date.now()) {
  const lines = files.map(
    (f) =>
      `INSERT INTO definition (id, version, sha256, min_core, body, updated_at) VALUES (${sqlString(f.id)}, ${sqlString(f.version)}, ${sqlString(f.sha256)}, ${sqlString(f.min_core)}, ${sqlString(f.body)}, ${now}) ` +
      `ON CONFLICT(id) DO UPDATE SET version = excluded.version, sha256 = excluded.sha256, min_core = excluded.min_core, body = excluded.body, updated_at = excluded.updated_at;`,
  );
  lines.push(
    `INSERT INTO definition_manifest (id, body, updated_at) VALUES (1, ${sqlString(JSON.stringify(manifest))}, ${now}) ` +
      `ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at;`,
  );
  return lines.join('\n') + '\n';
}
