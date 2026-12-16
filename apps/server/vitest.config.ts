import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Tests run in Node against real local D1 (SQLite in workerd) through wrangler's getPlatformProxy.
// The Worker entry (index.ts / mcp.ts) is exercised end to end by `npm run e2e` instead.
export default defineConfig({
  resolve: {
    alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/stubs/cloudflare-workers.ts', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    // Inline so the `cloudflare:workers` alias applies inside it too.
    server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } },
  },
});
