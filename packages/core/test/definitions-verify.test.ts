import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SiteDefinition } from '../src/adapter/types';
import { canonicalJson, hostsOverlap, privacyFloorOk, sha256Hex, verifyDefinitionUpdate, verifyManifestSignature } from '../src/definitions-verify';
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
    // The shipped Instagram definition marks image descriptions with `stand_in`, which only core 0.1.17 and later understand.
    const raw = readFileSync(join(import.meta.dirname, '../../../sites/instagram/site.json'), 'utf8');
    const def = JSON.parse(raw) as { id: string; version: string; min_core: string };
    expect(def.min_core).toBe('0.1.17');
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
    const old = await run('0.1.16');
    expect(old).toMatchObject({ manifestValid: true, accepted: [], rejected: [], skipped: [{ id: 'instagram', reason: 'needs core 0.1.17' }] });
    expect(fetched).toEqual([]);
    const now = await run('0.1.17');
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

describe('the privacy floor is matched by host as well as by id', () => {
  const site = (over: Partial<SiteDefinition> = {}): SiteDefinition => ({
    id: 'feedsite',
    name: 'Feed site',
    version: '2026.12.17-1',
    min_core: '0.1.0',
    hosts: ['feed.example.com', 'feed.example.net'],
    private_surfaces: [{ path: '^/dm(?:/|$)' }],
    items: { selector: '.cell', id: { attr: 'data-id' } },
    ...over,
  });
  const bundled = { feedsite: site() };

  /** Publishes `defs` in a manifest signed with a fresh key and verifies them against `bundled`. */
  async function verify(defs: SiteDefinition[]) {
    const { subtle } = globalThis.crypto;
    const k = (await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const files = Object.fromEntries(defs.map((d) => [d.id, JSON.stringify(d)]));
    const sites = await Promise.all(defs.map(async (d) => ({ id: d.id, version: d.version, sha256: await sha256Hex(files[d.id]!), min_core: d.min_core })));
    const signature = Buffer.from(await subtle.sign({ name: 'Ed25519' }, k.privateKey, new TextEncoder().encode(canonicalJson(sites)))).toString('base64');
    return verifyDefinitionUpdate({
      manifest: { sites, signature },
      publicKey: Buffer.from(await subtle.exportKey('raw', k.publicKey)).toString('base64'),
      fetchFile: async (id) => files[id]!,
      current: { feedsite: bundled.feedsite.version },
      bundled,
    });
  }

  it.each([
    ['the same host', ['feed.example.com']],
    ['a host under it', ['m.feed.example.com']],
    ['a host above it', ['example.net']],
  ])('a signed definition under a new id that covers %s of a bundled site is rejected', async (_name, hosts) => {
    const r = await verify([site({ id: 'feedsite_two', version: '2099.01.01-1', hosts, private_surfaces: [] })]);
    expect(r.manifestValid).toBe(true);
    expect(r.accepted).toEqual([]);
    expect(r.rejected).toEqual([{ id: 'feedsite_two', reason: 'covers a host of the bundled definition feedsite' }]);
  });

  it('a newer definition of the same site that leaves out one of its hosts is rejected, even with every private surface kept', async () => {
    const r = await verify([site({ version: '2099.01.01-1', hosts: ['feed.example.com'] })]);
    expect(r.accepted).toEqual([]);
    expect(r.rejected).toEqual([{ id: 'feedsite', reason: 'drops a host the bundled definition covers' }]);
    expect(privacyFloorOk(site({ hosts: ['feed.example.com'] }), bundled.feedsite)).toBe(false);
  });

  it('a newer definition that keeps the hosts (or widens them) and a new site elsewhere are accepted', async () => {
    const r = await verify([
      site({ version: '2099.01.01-1', hosts: ['feed.example.com', 'example.net'], private_surfaces: [{ path: '^/dm(?:/|$)' }, { path: '^/vault' }] }),
      site({ id: 'othersite', version: '2099.01.01-1', hosts: ['other.example.org'], private_surfaces: [] }),
    ]);
    expect(r.rejected).toEqual([]);
    expect(r.accepted.map((a) => a.def.id)).toEqual(['feedsite', 'othersite']);
  });

  it('hostsOverlap: equal, under or above, never a mere shared ending', () => {
    expect(hostsOverlap(['a.example.com'], ['example.com'])).toBe(true);
    expect(hostsOverlap(['example.com'], ['A.Example.com'])).toBe(true);
    expect(hostsOverlap(['notexample.com'], ['example.com'])).toBe(false);
    expect(hostsOverlap(['a.example.com'], ['b.example.com'])).toBe(false);
  });
});
