// Remote site-definition updates (PRD §7.1, spec/signing.md). Core's verifyDefinitionUpdate does
// steps 1–3 (signature → min_core → sha256 → schema → privacy floor); this module does the
// fetching, keeps last-good, and picks per site: newest valid remote → last-good → bundled.
import {
  compareDefinitionVersions,
  privacyFloorViolation,
  semverLte,
  verifyDefinitionUpdate,
  type DefinitionsManifest,
  type SiteDefinition,
} from '@rot-report/core';
import { apiUrl, authHeaders, errorFrom, errStr, HttpError, type Fetch } from './http';
import type { Db } from './idb';
import type { ActiveDefinition, Config } from './types';

export interface DefsState {
  /** Verified remote definitions, by site id. */
  lastGood: Record<string, { def: SiteDefinition; fetchedAt: number }>;
  checkedAt?: number;
  /** Why the last check failed as a whole (manifest fetch or signature). */
  error?: string;
  /** Sites rejected (or waiting for a newer core) in the last check, with the reason. */
  rejected: Record<string, string>;
}

export const DEFS_KEY = 'definitions';

/** Site versions are `YYYY.MM.DD-n`: date, then n as a number, so `-10` is newer than `-9` (core's compare). */
export const newer = (a: string, b: string) => compareDefinitionVersions(a, b) > 0;

/** What the collector should run with now, and where each definition came from. */
export function effectiveDefinitions(
  bundled: readonly SiteDefinition[],
  state: DefsState | undefined,
  coreVersion: string,
): { definitions: SiteDefinition[]; active: ActiveDefinition[] } {
  const byId = new Map(bundled.map((d) => [d.id, d]));
  const ids = new Set([...byId.keys(), ...Object.keys(state?.lastGood ?? {})]);
  const definitions: SiteDefinition[] = [];
  const active: ActiveDefinition[] = [];
  for (const id of [...ids].sort()) {
    const b = byId.get(id);
    const cached = state?.lastGood[id]?.def;
    // Re-check cached remote definitions against this build: a newer build may raise the privacy
    // floor, ship a newer bundled version, or carry an older core. One that breaks the floor is dropped here, never
    // handed to the collector: the floor is by host as well as by id, so a cached definition under another id that
    // covers a bundled site's hosts must not sit beside the bundled one.
    const lg = cached && !privacyFloorViolation(cached, bundled) ? cached : undefined;
    const lgUsable = lg && semverLte(lg.min_core, coreVersion);
    // The bundled one is checked too: a build must not run a definition its own core is too old for.
    const bUsable = b && semverLte(b.min_core, coreVersion);
    if (lgUsable && (!bUsable || newer(lg.version, b!.version))) {
      definitions.push(lg);
      active.push({ id, version: lg.version, source: state?.error ? 'last-good' : 'remote' });
    } else if (bUsable) {
      definitions.push(b);
      active.push({ id, version: b.version, source: 'bundled' });
    } else {
      // Nothing this core can run. The collector still gets the definition: it refuses it and then records nothing on
      // the site, instead of measuring it as a plain web page (which would take in the pages the definition keeps private).
      const d = b ?? lg;
      if (!d) continue;
      definitions.push(d);
      active.push({ id, version: d.version, source: b ? 'bundled' : 'last-good', needsCore: d.min_core });
    }
  }
  return { definitions, active };
}

export interface DefsDeps {
  db: Db;
  fetch: Fetch;
  config: Config;
  now: () => number;
  /** Raw 32-byte Ed25519 public key(s), base64: current, then next. Empty → remote updates are off for this build. */
  publicKey: string | readonly string[];
  bundled: readonly SiteDefinition[];
  coreVersion: string;
}

export async function loadDefsState(db: Db): Promise<DefsState> {
  return (await db.kvGet<DefsState>(DEFS_KEY)) ?? { lastGood: {}, rejected: {} };
}

export type DefsOutcome = { kind: 'ok'; updated: string[]; state: DefsState } | { kind: 'unauthorized' } | { kind: 'error'; error: string; state: DefsState };

class Unauthorized extends Error {}

export async function updateDefinitions(d: DefsDeps): Promise<DefsOutcome> {
  const state = await loadDefsState(d.db);
  const fail = async (error: string): Promise<DefsOutcome> => {
    const s: DefsState = { ...state, checkedAt: d.now(), error };
    await d.db.kvPut(DEFS_KEY, s);
    return { kind: 'error', error, state: s };
  };
  if (!d.publicKey.length) return fail('This build has no definitions public key (sites/definitions-public-key.txt), so remote updates are off; using bundled definitions.');

  const get = async (path: string): Promise<Response> => {
    const res = await d.fetch(apiUrl(d.config, path), { headers: authHeaders(d.config) });
    if (res.status === 401) throw new Unauthorized();
    if (!res.ok) throw await errorFrom(res);
    return res;
  };

  let manifest: DefinitionsManifest;
  try {
    manifest = (await (await get('/definitions/manifest.json')).json()) as DefinitionsManifest;
  } catch (e) {
    if (e instanceof Unauthorized) return { kind: 'unauthorized' };
    return fail(`manifest: ${e instanceof HttpError ? e.message : errStr(e)}`);
  }

  const bundledById = Object.fromEntries(d.bundled.map((b) => [b.id, b]));
  const current: Record<string, string | undefined> = {};
  for (const id of new Set([...Object.keys(bundledById), ...Object.keys(state.lastGood)])) {
    const versions = [state.lastGood[id]?.def.version, bundledById[id]?.version].filter((v): v is string => !!v);
    current[id] = versions.sort(compareDefinitionVersions).at(-1);
  }
  let unauthorized = false;
  const res = await verifyDefinitionUpdate({
    manifest,
    publicKey: d.publicKey,
    current,
    bundled: bundledById,
    coreVersion: d.coreVersion,
    fetchFile: async (id) => {
      try {
        return new Uint8Array(await (await get(`/definitions/${encodeURIComponent(id)}.json`)).arrayBuffer());
      } catch (e) {
        if (e instanceof Unauthorized) unauthorized = true;
        throw e;
      }
    },
  });
  if (unauthorized) return { kind: 'unauthorized' };
  if (!res.manifestValid) return fail('The manifest signature does not verify with this build’s key; keeping last-good definitions.');

  const lastGood = { ...state.lastGood };
  for (const a of res.accepted) lastGood[a.def.id] = { def: a.def, fetchedAt: d.now() };
  const rejected: Record<string, string> = {};
  for (const r of [...res.rejected, ...res.skipped]) rejected[r.id] = r.reason;
  const s: DefsState = { lastGood, rejected, checkedAt: d.now() };
  await d.db.kvPut(DEFS_KEY, s);
  return { kind: 'ok', updated: res.accepted.map((a) => a.def.id), state: s };
}
