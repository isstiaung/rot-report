import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256Hex, verifyDefinitionUpdate, verifyManifestSignature } from '../src/definitions-verify';
import { COLLECTOR_VERSION, semverLte } from '../src/version';

describe('key list (current + next)', () => {
  it('accepts a manifest signed by either key, rejects a third', async () => {
    const { subtle } = globalThis.crypto;
    const gen = async () => {
      const k = (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
      return { k, pub: Buffer.from(await subtle.exportKey('raw', k.publicKey)).toString('base64') };
    };
    const [cur, nxt, other] = [await gen(), await gen(), await gen()];
    const sites = [{ id: 'hn', version: '2026.12.17-1', sha256: 'a'.repeat(64), min_core: '0.1.0' }];
    const signWith = async (k: CryptoKeyPair) =>
      Buffer.from(await subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(canonicalJson(sites)))).toString('base64');
    const keys = [cur.pub, nxt.pub];
    expect(await verifyManifestSignature({ sites, signature: await signWith(cur.k) }, keys)).toBe(true);
    expect(await verifyManifestSignature({ sites, signature: await signWith(nxt.k) }, keys)).toBe(true);
    expect(await verifyManifestSignature({ sites, signature: await signWith(other.k) }, keys)).toBe(false);
    expect(await verifyManifestSignature({ sites, signature: await signWith(nxt.k) }, [])).toBe(false);
  });
});

describe('min_core', () => {
  it('a definition needing a newer core is skipped unfetched (the device keeps its current one); a new enough core accepts it', async () => {
    const { subtle } = globalThis.crypto;
    const k = (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const pub = Buffer.from(await subtle.exportKey('raw', k.publicKey)).toString('base64');
    // The shipped Instagram definition uses the `unsave` action, which only core 0.1.10 and later understand.
    const raw = readFileSync(join(import.meta.dirname, '../../../sites/instagram/site.json'), 'utf8');
    const def = JSON.parse(raw) as { id: string; version: string; min_core: string };
    expect(def.min_core).toBe('0.1.10');
    expect(semverLte(def.min_core, COLLECTOR_VERSION)).toBe(true);
    const sites = [{ id: def.id, version: def.version, sha256: await sha256Hex(raw), min_core: def.min_core }];
    const signature = Buffer.from(await subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(canonicalJson(sites)))).toString('base64');
    const fetched: string[] = [];
    const run = (coreVersion: string) =>
      verifyDefinitionUpdate({
        manifest: { sites, signature },
        publicKey: pub,
        fetchFile: async (id) => (fetched.push(id), raw),
        current: { instagram: '2026.12.20-1' },
        bundled: {},
        coreVersion,
      });
    const old = await run('0.1.8');
    expect(old).toMatchObject({ manifestValid: true, accepted: [], rejected: [], skipped: [{ id: 'instagram', reason: 'needs core 0.1.10' }] });
    expect(fetched).toEqual([]);
    const now = await run('0.1.10');
    expect(now.skipped).toEqual([]);
    expect(now.accepted.map((a) => a.def.version)).toEqual([def.version]);
  });

  it('every bundled definition runs on this core', () => {
    for (const id of ['x', 'instagram', 'hn']) {
      const def = JSON.parse(readFileSync(join(import.meta.dirname, `../../../sites/${id}/site.json`), 'utf8')) as { min_core: string };
      expect(semverLte(def.min_core, COLLECTOR_VERSION), `${id} needs core ${def.min_core}`).toBe(true);
    }
  });
});
