import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CSS, FONT_FILES, THEME_BOOT } from '../src/dashboard';

const root = fileURLToPath(new URL('..', import.meta.url).href);

describe('theme', () => {
  it('every colour pair passes WCAG AA in both modes, and the extension uses the same tokens', () => {
    expect(() => execFileSync(process.execPath, ['scripts/contrast.mjs'], { cwd: root, stdio: 'pipe' })).not.toThrow();
  });

  it('serves each font under a name that carries its hash (they are cached as immutable)', () => {
    for (const url of Object.values(FONT_FILES)) {
      const file = `${root}public${url}`;
      expect(existsSync(file), file).toBe(true);
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 8);
      expect(url).toContain(`.${hash}.woff2`);
      expect(CSS).toContain(url);
    }
    expect(readFileSync(`${root}public/_headers`, 'utf8')).toMatch(/\/fonts\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
    expect(existsSync(`${root}public/fonts/OFL-Archivo.txt`) && existsSync(`${root}public/fonts/OFL-SourceSerif4.txt`)).toBe(true);
  });

  it('the theme boot script is valid JavaScript (it runs before the first paint)', () => {
    expect(() => new Function(THEME_BOOT)).not.toThrow();
  });
});
