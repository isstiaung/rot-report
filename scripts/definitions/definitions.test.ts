import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson as coreCanonical,
  privacyFloorOk,
  sha256Hex,
  verifyDefinitionUpdate,
  verifyManifestSignature,
  type DefinitionsManifest,
} from '../../packages/core/src/definitions-verify';
import type { SiteDefinition } from '../../packages/core/src/adapter/types';
// @ts-expect-error plain ESM tooling without types
import { buildManifest, canonicalJson, newKeyPair, publicFromPrivatePem, publishSql, readSites, SITES_DIR } from './lib.mjs';

const here = import.meta.dirname;
const bundled = Object.fromEntries(readSites().map((s: { def: SiteDefinition }) => [s.def.id, s.def]));

function signed() {
  const keys = newKeyPair();
  const built = buildManifest({ privatePem: keys.privatePem });
  const files: Record<string, string> = Object.fromEntries(built.files.map((f: { id: string; body: string }) => [f.id, f.body]));
  return { keys, manifest: built.manifest as DefinitionsManifest, files };
}

describe('definitions signing', () => {
  it('canonical JSON matches between the tooling and core', () => {
    const v = { b: [3, { z: 1, a: 'é' }], a: null, c: 'x"y' };
    expect(canonicalJson(v)).toBe(coreCanonical(v));
    expect(coreCanonical(v)).toBe('{"a":null,"b":[3,{"a":"é","z":1}],"c":"x\\"y"}');
  });

  it('round-trips: build + sign with node:crypto, verify with WebCrypto', async () => {
    const { keys, manifest, files } = signed();
    expect(publicFromPrivatePem(keys.privatePem)).toBe(keys.publicB64);
    expect(manifest.sites.map((s) => s.id)).toEqual(['hn', 'instagram', 'x']);
    for (const s of manifest.sites) expect(s.sha256).toBe(await sha256Hex(readFileSync(join(SITES_DIR, s.id, 'site.json'))));
    expect(await verifyManifestSignature(manifest, keys.publicB64)).toBe(true);
    const r = await verifyDefinitionUpdate({ manifest, publicKey: keys.publicB64, fetchFile: async (id) => files[id]!, current: {}, bundled });
    expect(r.manifestValid).toBe(true);
    expect(r.rejected).toEqual([]);
    expect(r.accepted.map((a) => a.def.id).sort()).toEqual(['hn', 'instagram', 'x']);
  });

  it('rejects a tampered manifest, a wrong key and the placeholder key', async () => {
    const { keys, manifest } = signed();
    const other = newKeyPair();
    expect(await verifyManifestSignature(manifest, other.publicB64)).toBe(false);
    expect(await verifyManifestSignature(manifest, 'REPLACE_WITH_PUBLIC_KEY')).toBe(false);
    const tampered = { ...manifest, sites: manifest.sites.map((s, i) => (i === 0 ? { ...s, version: '2099.01.01-1' } : s)) };
    expect(await verifyManifestSignature(tampered, keys.publicB64)).toBe(false);
    const r = await verifyDefinitionUpdate({ manifest: tampered, publicKey: keys.publicB64, fetchFile: async () => '', current: {}, bundled });
    expect(r).toMatchObject({ manifestValid: false, accepted: [] });
  });

  it('rejects a file whose bytes do not match the signed hash', async () => {
    const { keys, manifest, files } = signed();
    const r = await verifyDefinitionUpdate({
      manifest,
      publicKey: keys.publicB64,
      fetchFile: async (id) => (id === 'x' ? files[id]!.replace('"X"', '"X!"') : files[id]!),
      current: {},
      bundled,
    });
    expect(r.rejected).toEqual([{ id: 'x', reason: 'sha256 mismatch' }]);
    expect(r.accepted).toHaveLength(2);
  });

  it('privacy floor: a signed definition that drops a bundled private surface is rejected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-sites-'));
    cpSync(SITES_DIR, dir, { recursive: true });
    const p = join(dir, 'x', 'site.json');
    const def = JSON.parse(readFileSync(p, 'utf8'));
    def.private_surfaces = def.private_surfaces.slice(1);
    def.version = '2099.01.01-1';
    writeFileSync(p, JSON.stringify(def, null, 2));
    const keys = newKeyPair();
    const built = buildManifest({ sitesDir: dir, privatePem: keys.privatePem });
    const files = Object.fromEntries(built.files.map((f: { id: string; body: string }) => [f.id, f.body]));
    const r = await verifyDefinitionUpdate({ manifest: built.manifest, publicKey: keys.publicB64, fetchFile: async (id) => files[id], current: {}, bundled });
    expect(r.rejected).toEqual([{ id: 'x', reason: 'removes a bundled private surface' }]);
    expect(privacyFloorOk({ ...bundled.x!, private_surfaces: [...bundled.x!.private_surfaces!, { path: '^/extra' }] }, bundled.x)).toBe(true);
  });

  it('skips versions it already has and definitions that need a newer core', async () => {
    const { keys, manifest, files } = signed();
    const r = await verifyDefinitionUpdate({
      manifest,
      publicKey: keys.publicB64,
      fetchFile: async (id) => files[id]!,
      current: { x: manifest.sites.find((s) => s.id === 'x')!.version },
      bundled,
      coreVersion: '0.0.9',
    });
    expect(r.accepted).toEqual([]);
    expect(r.skipped.map((s) => s.id).sort()).toEqual(['hn', 'instagram']);
  });

  it('buildManifest refuses invalid site.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-sites-'));
    cpSync(SITES_DIR, dir, { recursive: true });
    const p = join(dir, 'hn', 'site.json');
    writeFileSync(p, readFileSync(p, 'utf8').replace('"default_kind": "link"', '"default_kind": "linkk"'));
    expect(() => buildManifest({ sitesDir: dir, privatePem: newKeyPair().privatePem })).toThrow(/hn: .*default_kind/);
  });

  it('publish SQL upserts every definition and the manifest, escaping quotes', () => {
    const sql = publishSql({ manifest: { sites: [], signature: 's' }, files: [{ id: 'x', version: 'v', sha256: 'h', min_core: '0.1.0', body: `{"a":"it's"}` }] }, 42);
    expect(sql).toContain(`INSERT INTO definition (id, version, sha256, min_core, body, updated_at) VALUES ('x', 'v', 'h', '0.1.0', '{"a":"it''s"}', 42) ON CONFLICT(id) DO UPDATE`);
    expect(sql).toContain(`INSERT INTO definition_manifest (id, body, updated_at) VALUES (1, '{"sites":[],"signature":"s"}', 42) ON CONFLICT(id) DO UPDATE`);
  });

  it('keys-create writes a 0600 PKCS#8 key, the public key, and refuses to overwrite', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-keys-'));
    const key = join(dir, 'nested', 'signing.key');
    const pub = join(dir, 'pub.txt');
    const run = () => spawnSync(process.execPath, [join(here, 'keys-create.mjs'), '--key', key, '--public-out', pub], { encoding: 'utf8' });
    const first = run();
    expect(first.status, first.stderr).toBe(0);
    expect(statSync(key).mode & 0o777).toBe(0o600);
    const pem = readFileSync(key, 'utf8');
    expect(pem).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect(readFileSync(pub, 'utf8').trim()).toBe(publicFromPrivatePem(pem));
    const second = run();
    expect(second.status).toBe(1);
    expect(second.stderr).toMatch(/Refusing to overwrite/);
    expect(readFileSync(key, 'utf8')).toBe(pem);
  });

  it('publish.mjs is a dry run by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-pub-'));
    const key = join(dir, 'k');
    writeFileSync(key, newKeyPair().privatePem, { mode: 0o600 });
    const r = spawnSync(process.execPath, [join(here, 'publish.mjs'), '--key', key, '--db', 'testdb'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/Dry run/);
    expect(r.stdout).toMatch(/wrangler d1 execute testdb --remote --file=/);
    expect(existsSync(join(here, '../../dist/definitions/publish.sql'))).toBe(true);
  });
});
