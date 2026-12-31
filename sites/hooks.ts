/** Build-time hooks for every bundled site, keyed by site id. Imported by the IIFE build and the extension.
 * Empty: everything now fits in site.json (Hacker News authors use `first_of`). Add a site here only for logic JSON cannot express. */
import type { HooksMap } from '@rot-report/core';

export const bundledHooks: HooksMap = {};
