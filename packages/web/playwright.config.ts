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
    // The tests' own API calls (page.request, request) speak for the user, as the app does (api.ts sends it on every
    // call): without the header the coordinator labels what they make as a script's. scriptThreads.spec.ts makes a
    // context without it on purpose.
    extraHTTPHeaders: { 'x-switchboard-client': 'web' },
    trace: 'retain-on-failure',
  },
  // keyboard.spec.ts runs in WebKit (an iPhone's engine); everything else in Chromium.
  projects: [
    { name: 'chromium', testIgnore: /keyboard\.spec\.ts/, use: { channel: 'chromium' } },
    { name: 'webkit', testMatch: /keyboard\.spec\.ts/, use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'node scripts/e2e-server.ts',
    cwd: '../..',
    port: 7795,
    timeout: 60_000,
    reuseExistingServer: false,
    stdout: 'pipe',
  },
});
