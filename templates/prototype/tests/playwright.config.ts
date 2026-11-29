// Host-owned. The host starts the test instance and passes its ports through the environment.
import { defineConfig } from '@playwright/test';

const webPort = process.env.TDD_TEST_WEB_PORT ?? '5174';

export default defineConfig({
  testDir: '.',
  testMatch: ['e2e/**/*.spec.ts', 'api/**/*.spec.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [['json', { outputFile: '../.tmp/test-results.json' }], ['line']],
  outputDir: '../.tmp/test-output',
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    trace: 'retain-on-failure',
  },
});
