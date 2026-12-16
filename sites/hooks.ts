/** Build-time hooks for every bundled site, keyed by site id. Imported by the IIFE build and the extension. */
import type { HooksMap } from '@info-diet/core';
import hn from './hn/hooks';

export const bundledHooks: HooksMap = { hn };
