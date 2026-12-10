import { defineConfig } from '@playwright/test';

// UI smoke tests (spec section 11, item 5). Run from the repo root: npm run test:e2e (it builds the app first).
// channel 'chromium' is the full Chromium build: some endpoint-protection tools block Playwright's headless shell.
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: '../../test-results',
  use: {
    baseURL: 'http://127.0.0.1:7795',
    channel: 'chromium',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node scripts/e2e-server.ts',
    cwd: '../..',
    port: 7795,
    timeout: 60_000,
    reuseExistingServer: false,
    stdout: 'pipe',
  },
});
