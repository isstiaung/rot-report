// Saves from Quiet Feed came in as messages from another extension. Nothing takes such messages any more: the manifest
// names no extension that may send them, and no part of the extension listens for them or sends one itself.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const sources = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|html)$/.test(e.name) ? [join(dir, e.name)] : []));

describe('messages from other extensions', () => {
  it('the manifest in wxt.config.ts has no `externally_connectable`', () => {
    const config = read('wxt.config.ts');
    expect(config).toContain('manifest:');
    expect(config).not.toContain('externally_connectable');
  });

  it('the background entry registers no listener for them, and no source file does', () => {
    const files = [...sources('entrypoints'), ...sources('lib')];
    expect(files).toContain(join('entrypoints', 'background.ts'));
    // The listener it does register, so the check is reading the right file.
    expect(read(join('entrypoints', 'background.ts'))).toContain('runtime.onMessage.addListener');
    for (const f of files) expect(read(f), f).not.toMatch(/onMessageExternal|onConnectExternal|externally_connectable/);
  });

  it('nothing is sent to Quiet Feed’s extension', () => {
    for (const f of [...sources('entrypoints'), ...sources('lib'), 'wxt.config.ts']) expect(read(f), f).not.toContain('fgiehgdneefdcgabpdmoapggegmmoimm');
  });
});
