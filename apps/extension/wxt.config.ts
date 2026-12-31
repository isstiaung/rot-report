import { defineConfig } from 'wxt';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Public half of an RSA key generated for this extension. It pins the extension ID to
// nhcejipnkmlobheepoiljoggjffamkjp on every machine and every unpacked load, so the
// pages can be typed into the address bar on a phone with no toolbar. The private half
// was discarded: the extension is only ever loaded unpacked, never packed as a .crx.
const MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0lS48OVbVytDSI/6kc6H6D1hVamU7O21xPa478teS2FXOXheWsRWWrHh47e65PQ2UVUw5xaS1HPtshBn19h01r/7JtEuKLs+tZt17VQ4cOhVB+xNEVIBnlSJDxV4kRq4goMk7KTlQcPPx8SSRKZgUOlL9S1W8LAWXu4e9dvNiwzRtyA6qu7zBdONEMX9lnmJ9HFGI01kW0Os1/geAkZ+Q/vWqTzedQqOe2jovUpOEe4ZJGA/YAAJAV9GVB9w0F8617TOinBsbJwdMccV1lEGLADxAVinD1IMfUysGG912U6MAAzJWj9ZRw3Pir08ndr1jZb+G2hLl1Ahh1Q4ILhHXwIDAQAB';

export default defineConfig({
  srcDir: '.',
  manifestVersion: 3,
  browser: 'chrome',
  // packages/core and sites/* are plain source in the monorepo checkout; the extension
  // bundles them through relative paths, so `npm ci` here needs no root workspace install.
  alias: {
    '@rot-report/core': here('../../packages/core/src/index.ts'),
  },
  vite: () => ({
    server: { fs: { allow: [here('../..')] } },
  }),
  manifest: {
    name: 'Rot Report',
    description: 'Measures (never blocks) what you read and sends it to your own Rot Report server.',
    key: MANIFEST_KEY,
    // scripting: after an update, put a fresh content script into tabs that were already open (lib/reinject.ts).
    permissions: ['storage', 'alarms', 'tabs', 'webNavigation', 'idle', 'scripting'],
    // Content scripts measure every http(s) page (exclusions are applied at runtime), and the
    // service worker talks to the server URL you enter, which can be any origin.
    host_permissions: ['<all_urls>'],
    action: { default_title: 'Rot Report' },
    // Private windows: Brave's own "Allow in Private" switch decides (off by default). Turn it on
    // in brave://extensions to have private browsing measured too.
    incognito: 'spanning',
  },
  zip: {
    artifactTemplate: 'rot-report-{{version}}-{{browser}}.zip',
  },
  // The project's licence travels inside every build, beside the font's own (fonts/OFL-Archivo.txt).
  hooks: {
    'build:publicAssets'(_wxt, files) {
      files.push({ absoluteSrc: here('../../LICENSE'), relativeDest: 'LICENSE' });
    },
  },
});
