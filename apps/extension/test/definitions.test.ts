import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256Hex, type DefinitionsManifest as Manifest } from '@rot-report/core';
import { effectiveDefinitions, loadDefsState, newer, updateDefinitions, type DefsDeps } from '../lib/definitions';
import type { Config, SiteDefinition } from '../lib/types';
import { fakeFetch, freshDb, json } from './helpers';

const config: Config = { serverUrl: 'https://rr.example', token: 'idt_x', pairedAt: 0 };
const b64 = (u: ArrayBuffer | Uint8Array) => Buffer.from(u instanceof Uint8Array ? u : new Uint8Array(u)).toString('base64');

function hn(version: string, extra: Partial<SiteDefinition> = {}): SiteDefinition {
  // minimal valid definition
  return {
    id: 'hn',
    name: 'Hacker News',
    version,
    min_core: '0.1.0',
    hosts: ['news.ycombinator.com'],
    private_surfaces: [{ path: '^/threads' }],
    items: { selector: 'tr.athing', id: { attr: 'id' } },
    ...extra,
  };
}

async function keys() {
  const k = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { priv: k.privateKey, pub: b64(await crypto.subtle.exportKey('raw', k.publicKey)) };
}

/** A fake server publishing `files` (raw text per site id), signing the manifest with `signer`. */
async function publish(files: Record<string, string>, signer: CryptoKey, tweakSites: (s: Manifest['sites']) => void = () => {}) {
  const sites = [];
  for (const [id, text] of Object.entries(files)) {
    const def = JSON.parse(text) as SiteDefinition;
    sites.push({ id, version: def.version, sha256: await sha256Hex(new TextEncoder().encode(text)), min_core: def.min_core });
  }
  tweakSites(sites);
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, signer, new TextEncoder().encode(canonicalJson(sites)));
  const manifest: Manifest = { sites, signature: b64(sig) };
  return fakeFetch((url) => {
    if (url.endsWith('/definitions/manifest.json')) return json(200, manifest);
    const id = /\/definitions\/(.+)\.json$/.exec(url)?.[1];
    if (id && files[id]) return new Response(files[id], { status: 200 });
    return json(404, { error: 'not_found' });
  });
}

describe('definitions: verification chain and fallback', () => {
  const bundled = [hn('2026.12.17-1')];

  async function run(fetchFake: ReturnType<typeof fakeFetch>, pub: string, db = freshDb(), over: Partial<DefsDeps> = {}) {
    const deps: DefsDeps = { db, fetch: fetchFake.fetch, config, now: () => 42, publicKey: pub, bundled, coreVersion: '0.1.0', ...over };
    const out = await updateDefinitions(deps);
    return { out, db, eff: effectiveDefinitions(bundled, await loadDefsState(db), deps.coreVersion) };
  }

  it('accepts a newer, signed, hash-matching, schema-valid definition', async () => {
    const k = await keys();
    const f = await publish({ hn: JSON.stringify(hn('2026.12.18-1', { private_surfaces: [{ path: '^/threads' }, { path: '^/x' }] })) }, k.priv);
    const { out, eff } = await run(f, k.pub);
    expect(out.kind).toBe('ok');
    expect(eff.active).toEqual([{ id: 'hn', version: '2026.12.18-1', source: 'remote' }]);
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer idt_x');
  });

  it('bad signature → keeps last-good, else bundled', async () => {
    const k = await keys();
    const other = await keys();
    const db = freshDb();
    await run(await publish({ hn: JSON.stringify(hn('2026.12.18-1')) }, k.priv), k.pub, db);
    const forged = await publish({ hn: JSON.stringify(hn('2026.12.19-1')) }, other.priv);
    const { out, eff } = await run(forged, k.pub, db);
    expect(out.kind).toBe('error');
    expect(eff.active).toEqual([{ id: 'hn', version: '2026.12.18-1', source: 'last-good' }]);
    const fresh = await run(forged, k.pub);
    expect(fresh.eff.active[0]).toMatchObject({ version: '2026.12.17-1', source: 'bundled' });
  });

  it('rejects hash mismatch, schema failure, lookbehind, min_core too new, and a weakened privacy floor', async () => {
    const k = await keys();
    const cases: [string, (files: Record<string, string>) => Promise<ReturnType<typeof fakeFetch>>, RegExp][] = [
      ['sha', async () => publish({ hn: JSON.stringify(hn('2026.12.18-1')) }, k.priv, (s) => (s[0]!.sha256 = '0'.repeat(64))), /sha256/],
      ['schema', async () => publish({ hn: JSON.stringify(hn('2026.12.18-1', { hosts: [] })) }, k.priv), /invalid/],
      ['regex', async () => publish({ hn: JSON.stringify(hn('2026.12.18-1', { private_surfaces: [{ path: '^/threads' }, { path: '(?<=a)b' }] })) }, k.priv), /lookbehind/],
      ['min_core', async () => publish({ hn: JSON.stringify(hn('2026.12.18-1', { min_core: '9.0.0' })) }, k.priv), /needs core 9\.0\.0/],
      ['privacy', async () => publish({ hn: JSON.stringify(hn('2026.12.18-1', { private_surfaces: [] })) }, k.priv), /private surface/],
    ];
    for (const [name, make, why] of cases) {
      const { out, eff } = await run(await make({}), k.pub);
      expect(out.kind, name).toBe('ok');
      if (out.kind === 'ok') expect(out.state.rejected.hn, name).toMatch(why);
      expect(eff.active[0], name).toMatchObject({ source: 'bundled', version: '2026.12.17-1' });
    }
  });

  it('does not fetch site files that are not newer; no public key → bundled', async () => {
    const k = await keys();
    const f = await publish({ hn: JSON.stringify(hn('2026.12.17-1')) }, k.priv);
    await run(f, k.pub);
    expect(f.calls.map((c) => c.url)).toEqual(['https://rr.example/definitions/manifest.json']);
    const { out, eff } = await run(f, '');
    expect(out.kind).toBe('error');
    expect(eff.active[0]!.source).toBe('bundled');
  });

  it('a newer build (bundled newer than last-good, or a raised privacy floor) wins over the cache', () => {
    const state = { lastGood: { hn: { def: hn('2026.12.18-1'), fetchedAt: 1 } }, rejected: {} };
    expect(effectiveDefinitions([hn('2026.12.20-1')], state, '0.1.0').active[0]).toMatchObject({ source: 'bundled', version: '2026.12.20-1' });
    const stricter = [hn('2026.12.17-1', { private_surfaces: [{ path: '^/threads' }, { path: '^/new-private' }] })];
    expect(effectiveDefinitions(stricter, state, '0.1.0').active[0]).toMatchObject({ source: 'bundled' });
    expect(effectiveDefinitions(bundled, state, '0.1.0').active[0]).toMatchObject({ source: 'remote', version: '2026.12.18-1' });
  });

  it('a signed definition under another id that covers a bundled site’s host is rejected, and one cached by an older build is not used', async () => {
    const k = await keys();
    const twin = hn('2026.12.18-1', { id: 'hn_two', private_surfaces: [] });
    const { out, eff } = await run(await publish({ hn_two: JSON.stringify(twin) }, k.priv), k.pub);
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.state.rejected.hn_two).toMatch(/covers a host of the bundled definition hn/);
    expect(eff.active).toEqual([{ id: 'hn', version: '2026.12.17-1', source: 'bundled' }]);
    // Already in the cache (an older build took it): this build leaves it out, and the collector never sees it.
    const state = { lastGood: { hn_two: { def: twin, fetchedAt: 1 }, a_sub: { def: { ...twin, id: 'a_sub', hosts: ['m.news.ycombinator.com'] }, fetchedAt: 1 } }, rejected: {} };
    const cached = effectiveDefinitions(bundled, state, '0.1.0');
    expect(cached.active).toEqual([{ id: 'hn', version: '2026.12.17-1', source: 'bundled' }]);
    expect(cached.definitions).toEqual(bundled);
  });

  it('a newer signed definition of a site that leaves out one of its hosts is rejected', async () => {
    const k = await keys();
    const two = [hn('2026.12.17-1', { hosts: ['news.ycombinator.com', 'hn.example.org'] })];
    const f = await publish({ hn: JSON.stringify(hn('2026.12.18-1')) }, k.priv);
    const { out } = await run(f, k.pub, freshDb(), { bundled: two });
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.state.rejected.hn).toMatch(/drops a host/);
    const state = { lastGood: { hn: { def: hn('2026.12.18-1'), fetchedAt: 1 } }, rejected: {} };
    expect(effectiveDefinitions(two, state, '0.1.0').active).toEqual([{ id: 'hn', version: '2026.12.17-1', source: 'bundled' }]);
  });

  it('a bundled definition this build’s core is too old for is not run: an older usable one is, or nothing is recorded on the site', () => {
    const tooNew = hn('2026.12.20-1', { min_core: '0.2.0' });
    // An older verified one from the server that this core can run is used instead.
    const state = { lastGood: { hn: { def: hn('2026.12.18-1'), fetchedAt: 1 } }, rejected: {} };
    const eff = effectiveDefinitions([tooNew], state, '0.1.0');
    expect(eff.active).toEqual([{ id: 'hn', version: '2026.12.18-1', source: 'remote' }]);
    expect(eff.definitions.map((d) => d.version)).toEqual(['2026.12.18-1']);
    // With nothing usable, the collector is still handed the definition, marked as needing a newer core: it refuses it
    // and records nothing on the site (core 0.1.11), instead of measuring Hacker News as a plain web page.
    const none = effectiveDefinitions([tooNew], undefined, '0.1.0');
    expect(none.active).toEqual([{ id: 'hn', version: '2026.12.20-1', source: 'bundled', needsCore: '0.2.0' }]);
    expect(none.definitions).toEqual([tooNew]);
    // The same for a cached server definition with no bundled one behind it.
    const orphan = effectiveDefinitions([], { lastGood: { hn: { def: tooNew, fetchedAt: 1 } }, rejected: {} }, '0.1.0');
    expect(orphan.active).toEqual([{ id: 'hn', version: '2026.12.20-1', source: 'last-good', needsCore: '0.2.0' }]);
    expect(orphan.definitions).toEqual([tooNew]);
    // A core new enough runs it as before.
    expect(effectiveDefinitions([tooNew], undefined, '0.2.0').active).toEqual([{ id: 'hn', version: '2026.12.20-1', source: 'bundled' }]);
  });

  it('this build’s own bundled definitions all run on its core', async () => {
    const { BUNDLED_DEFINITIONS, CORE_VERSION } = await import('../lib/bundled');
    const eff = effectiveDefinitions(BUNDLED_DEFINITIONS, undefined, CORE_VERSION);
    expect(eff.active.map((a) => a.id)).toEqual(['hn', 'instagram', 'x']);
    expect(eff.active.filter((a) => a.needsCore)).toEqual([]);
  });

  it('versions compare by date, then n as a number (core compareDefinitionVersions)', () => {
    expect(newer('2026.12.18-1', '2026.12.17-9')).toBe(true);
    expect(newer('2026.12.17-1', '2026.12.17-1')).toBe(false);
    // -10 is newer than -9 (numeric, not string, comparison)
    expect(newer('2026.12.17-10', '2026.12.17-9')).toBe(true);
    expect(newer('2026.12.17-9', '2026.12.17-10')).toBe(false);
    // a verified remote -10 beats a bundled -9
    const state = { lastGood: { hn: { def: hn('2026.12.17-10'), fetchedAt: 1 } }, rejected: {} };
    expect(effectiveDefinitions([hn('2026.12.17-9')], state, '0.1.0').active[0]).toMatchObject({ source: 'remote', version: '2026.12.17-10' });
  });
});
