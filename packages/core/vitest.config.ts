import { defineConfig } from 'vitest/config';

// Runs core's own tests plus every site's fixture tests (sites/*/site.test.ts) and the definitions tooling
// tests (scripts/definitions/*.test.ts), so `npm test -w @rot-report/core` covers everything this package owns.
export default defineConfig({
  test: {
    root: '../..',
    include: ['packages/core/test/**/*.test.ts', 'sites/*/site.test.ts', 'scripts/definitions/*.test.ts'],
  },
});
