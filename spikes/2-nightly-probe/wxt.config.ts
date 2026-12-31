import { defineConfig } from 'wxt';

// Public half of a throwaway RSA key. It pins the extension ID to
// bmadbpgoiggbemecnicahfjipndnphia on every machine and every unpacked load,
// so you can type chrome-extension://bmadbpgoiggbemecnicahfjipndnphia/results.html
// on a phone that has no toolbar. The private half was never kept: this
// build is never packed or published.
const MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvvb9fMmwROPIpqA4fWk96ABcQLqnLSeaGA8hG2BPw00ROj4L1QhJrX3BKCOP2W4Nbw153mjXKB40M5jtL40EaYkgCM9M5i+sksWg09AXZV7RYFjNOcbcL24XygzSb/n+fzkkHSM0hQpESQZQzggVQxTnwxf6Ae8aq2rRXs3fl/r0Ip1ZYDYebk6QEoY8GkpDwuGU5dAnBjrRbzf4/alvWvmGL8X2h0REc7zx0dQaCEqOJx0eB3FVdTMCp1gzL/PZfAQtG5eJFpoQBluaWdo71pElFUwgHDXcbT+j5A5bMXGEDyMRuvocmNT4yeVe1HPlL6scLhdemg8TvWog/gqTkwIDAQAB';

export default defineConfig({
  srcDir: '.',
  manifestVersion: 3,
  browser: 'chrome',
  manifest: {
    name: 'info-diet nightly probe',
    description: 'Throwaway feasibility probe (PRD spikes 2 and 3). Records which extension APIs work; captures page fixtures.',
    key: MANIFEST_KEY,
    permissions: ['tabs', 'webNavigation', 'idle', 'alarms', 'storage'],
    // downloads is NOT requested up front; the results page asks for it at
    // runtime so the optional-permission flow itself is probed.
    optional_permissions: ['downloads'],
    host_permissions: [
      'https://x.com/*',
      'https://*.instagram.com/*',
      'https://news.ycombinator.com/*',
    ],
    // Requested at runtime by the options page, only for the origin of the
    // fetch-probe URL the user types in.
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'info-diet probe' },
  },
});
