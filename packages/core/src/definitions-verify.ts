/**
 * Device-side verification of published site definitions (spec/signing.md), with WebCrypto Ed25519.
 * Used by the extension service worker (and tests). Quiet Feed native implements the same steps itself.
 */
import type { SiteDefinition } from './adapter/types';
import { validateDefinition } from './adapter/validate';
import { COLLECTOR_VERSION, compareDefinitionVersions, semverLte } from './version';

export interface ManifestEntry {
  id: string;
  version: string;
  sha256: string;
  min_core: string;
}

export interface DefinitionsManifest {
  sites: ManifestEntry[];
  signature: string;
}

/** Keys sorted at every level, no whitespace (spec/signing.md). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const o = value as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toBytes(data: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

/** Copy into a fresh ArrayBuffer-backed view (WebCrypto typings dislike SharedArrayBuffer-backed views). */
function buf(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(b.byteLength));
  out.set(b);
  return out;
}

export async function sha256Hex(data: Uint8Array | ArrayBuffer | string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf(toBytes(data))));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isPlaceholderPublicKey(key: string): boolean {
  return !key || key.trim() === '' || key.trim() === 'REPLACE_WITH_PUBLIC_KEY';
}

/**
 * Step 1: the manifest's `sites` signed with a bundled public key (raw 32 bytes, base64). Builds carry the current
 * key and the next one (spec/signing.md, key custody), so a list is accepted: any one valid signature passes.
 */
export async function verifyManifestSignature(manifest: DefinitionsManifest, publicKeys: string | readonly string[]): Promise<boolean> {
  for (const k of typeof publicKeys === 'string' ? [publicKeys] : publicKeys) {
    if (await verifyWithKey(manifest, k)) return true;
  }
  return false;
}

async function verifyWithKey(manifest: DefinitionsManifest, publicKeyB64: string): Promise<boolean> {
  if (isPlaceholderPublicKey(publicKeyB64)) return false;
  if (!manifest || !Array.isArray(manifest.sites) || typeof manifest.signature !== 'string') return false;
  try {
    const raw = base64ToBytes(publicKeyB64);
    if (raw.length !== 32) return false;
    const key = await crypto.subtle.importKey('raw', buf(raw), { name: 'Ed25519' }, false, ['verify']);
    const data = new TextEncoder().encode(canonicalJson(manifest.sites));
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, buf(base64ToBytes(manifest.signature)), buf(data));
  } catch {
    return false;
  }
}

function conditionKey(c: unknown): string {
  return canonicalJson(c);
}

/** A definition listing `a` is used on `b`: the same host, or a host under it. */
function covers(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return y === x || y.endsWith(`.${x}`);
}

/** Two host lists overlap when some page could match both: a host of one is the same as, under or above a host of the other. */
export function hostsOverlap(a: readonly string[], b: readonly string[]): boolean {
  return a.some((x) => b.some((y) => covers(x, y) || covers(y, x)));
}

/** Every host `bundled` covers is still covered by `candidate`. */
function keepsHosts(candidate: SiteDefinition, bundled: SiteDefinition): boolean {
  return bundled.hosts.every((h) => candidate.hosts.some((c) => covers(c, h)));
}

/**
 * Step 3: a remote definition may add private surfaces, never remove a bundled one, and it still covers every host the
 * bundled one covers (a host left out would be measured as a plain web page, private pages and all).
 */
export function privacyFloorOk(candidate: SiteDefinition, bundled: SiteDefinition | undefined): boolean {
  if (!bundled) return true;
  if (!keepsHosts(candidate, bundled)) return false;
  const have = new Set((candidate.private_surfaces ?? []).map(conditionKey));
  return (bundled.private_surfaces ?? []).every((c) => have.has(conditionKey(c)));
}

/** How a definition breaks the floor: it removes a private surface, drops a host, or covers the hosts of the definition `id`. */
export interface FloorViolation {
  kind: 'surface' | 'host' | 'overlap';
  /** The bundled definition whose floor is broken. */
  id: string;
}

/**
 * Step 3 against every bundled definition: how `candidate` breaks the floor, or null if it may be used. The floor is
 * matched by host as well as by id: a definition under a new id that covers a bundled site's hosts would have no floor
 * of its own and could be the one picked for those hosts, so it is refused outright.
 */
export function privacyFloorViolation(candidate: SiteDefinition, bundled: Iterable<SiteDefinition | undefined>): FloorViolation | null {
  for (const b of bundled) {
    if (!b) continue;
    if (b.id !== candidate.id) {
      if (hostsOverlap(candidate.hosts, b.hosts)) return { kind: 'overlap', id: b.id };
    } else if (!keepsHosts(candidate, b)) return { kind: 'host', id: b.id };
    else if (!privacyFloorOk(candidate, b)) return { kind: 'surface', id: b.id };
  }
  return null;
}

export interface VerifyUpdateOptions {
  manifest: DefinitionsManifest;
  /** Bundled public key(s), raw 32 bytes base64: the current key and, when present, the next one. */
  publicKey: string | readonly string[];
  /** Fetch `/definitions/<id>.json`, returning the exact bytes (or text). */
  fetchFile: (id: string) => Promise<Uint8Array | ArrayBuffer | string>;
  /** Versions the device already has (last-good or bundled), by site id. */
  current: Record<string, string | undefined>;
  /** Definitions bundled with the build, by site id: the privacy floor. */
  bundled: Record<string, SiteDefinition | undefined>;
  /** Defaults to this collector's version. */
  coreVersion?: string;
}

export interface VerifyUpdateResult {
  manifestValid: boolean;
  /** Verified definitions to store as last-good. `raw` is the exact text that was hashed. */
  accepted: Array<{ def: SiteDefinition; raw: string }>;
  rejected: Array<{ id: string; reason: string }>;
  /** Newer, but waiting for a newer core. */
  skipped: Array<{ id: string; reason: string }>;
}

/** Steps 1–3 of spec/signing.md. Storing last-good and the fallback order (step 4) are the host's job. */
export async function verifyDefinitionUpdate(o: VerifyUpdateOptions): Promise<VerifyUpdateResult> {
  const res: VerifyUpdateResult = { manifestValid: false, accepted: [], rejected: [], skipped: [] };
  if (!(await verifyManifestSignature(o.manifest, o.publicKey))) return res;
  res.manifestValid = true;
  const core = o.coreVersion ?? COLLECTOR_VERSION;
  for (const entry of o.manifest.sites) {
    const have = o.current[entry.id];
    if (have !== undefined && compareDefinitionVersions(entry.version, have) <= 0) continue;
    if (!semverLte(entry.min_core, core)) {
      res.skipped.push({ id: entry.id, reason: `needs core ${entry.min_core}` });
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = toBytes(await o.fetchFile(entry.id));
    } catch (e) {
      res.rejected.push({ id: entry.id, reason: `fetch failed: ${(e as Error).message}` });
      continue;
    }
    if ((await sha256Hex(bytes)) !== entry.sha256.toLowerCase()) {
      res.rejected.push({ id: entry.id, reason: 'sha256 mismatch' });
      continue;
    }
    const raw = new TextDecoder().decode(bytes);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      res.rejected.push({ id: entry.id, reason: 'not JSON' });
      continue;
    }
    const v = validateDefinition(parsed);
    if (!v.ok) {
      res.rejected.push({ id: entry.id, reason: `invalid: ${v.errors.slice(0, 3).join('; ')}` });
      continue;
    }
    if (v.def.id !== entry.id || v.def.version !== entry.version || v.def.min_core !== entry.min_core) {
      res.rejected.push({ id: entry.id, reason: 'file does not match its manifest entry' });
      continue;
    }
    const broken = privacyFloorViolation(v.def, Object.values(o.bundled));
    if (broken) {
      const reason = { surface: 'removes a bundled private surface', host: 'drops a host the bundled definition covers', overlap: `covers a host of the bundled definition ${broken.id}` }[broken.kind];
      res.rejected.push({ id: entry.id, reason });
      continue;
    }
    res.accepted.push({ def: v.def, raw });
  }
  return res;
}
