/**
 * IIFE entry for Quiet Feed's WebView: `RotReportCollector = { createCollector, version }`.
 * Bundled site hooks are applied by default; Quiet Feed's native code injects verified definitions.
 */
import { createCollector as create, type Collector, type CollectorOptions } from './collector';
import { COLLECTOR_VERSION } from './version';
import { bundledHooks } from '../../../sites/hooks';

export function createCollector(opts: CollectorOptions): Collector {
  return create({ ...opts, hooks: { ...bundledHooks, ...opts.hooks } });
}

export const version = COLLECTOR_VERSION;
