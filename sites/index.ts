/**
 * Bundled site definitions (the last fallback in PRD §7.1) and hooks. Hosts import this file by path:
 *   import { bundledDefinitions, bundledHooks } from '../../sites';
 */
import type { SiteDefinition } from '@rot-report/core';
import hn from './hn/site.json';
import instagram from './instagram/site.json';
import x from './x/site.json';

export { bundledHooks } from './hooks';

export const bundledDefinitions: SiteDefinition[] = [x, instagram, hn] as unknown as SiteDefinition[];
