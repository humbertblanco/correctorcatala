import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests for the unpacked extension (see e2e/harness.ts).
 *
 *   pnpm e2e                         build, then run everything
 *   E2E_SKIP_BUILD=1 pnpm e2e        reuse .output/chrome-mv3
 *   pnpm e2e --project=stub          only the stub-server self-checks (no browser)
 *   E2E_HEADED=1 pnpm e2e textarea   watch one file run headed
 */
export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/.results/test-results',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  retries: 0,
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'build', testMatch: /build\.setup\.ts$/ },
    { name: 'stub', testMatch: /stub-server\.spec\.ts$/ },
    {
      name: 'extension',
      testMatch: /\.spec\.ts$/,
      testIgnore: /stub-server\.spec\.ts$/,
      dependencies: ['build'],
    },
  ],
});
