import { describe, expect, it } from 'vitest';
import { canonicalJson, verifyManifestSignature } from '../src/definitions-verify';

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
