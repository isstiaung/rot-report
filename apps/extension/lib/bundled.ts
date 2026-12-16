// Build-time inputs from the monorepo checkout, bundled by Vite through relative paths (so CI
// needs no root workspace install):
//   sites/index.ts   bundled site definitions (last link of the fallback chain) and build-time hooks
//   @info-diet/core  collector version (compared with min_core) and the definitions public key,
//                    generated from sites/definitions-public-key.txt
import { COLLECTOR_VERSION, DEFINITIONS_PUBLIC_KEY, isPlaceholderPublicKey, type SiteDefinition } from '@info-diet/core';
import { bundledDefinitions } from '../../../sites/index';

export const BUNDLED_DEFINITIONS: SiteDefinition[] = [...bundledDefinitions].sort((a, b) => a.id.localeCompare(b.id));
/** Empty when the build carries the placeholder key: remote definition updates are then off. */
export const PUBLIC_KEY: string = isPlaceholderPublicKey(DEFINITIONS_PUBLIC_KEY) ? '' : DEFINITIONS_PUBLIC_KEY;
export const CORE_VERSION: string = COLLECTOR_VERSION;
