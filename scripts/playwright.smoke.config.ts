// Smoke test of the host UI against the fake builder. Uses its own ports and projects folder,
// so it can run while your real `npm run dev` is up.
import { defineConfig } from '@playwright/test';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
export const SMOKE = {
  hostPort: 4820,
  uiPort: 4821,
  portBase: 4960,
  projectsDir: path.join(root, '.tmp', 'smoke-projects'),
};

export default defineConfig({
  testDir: '.',
  testMatch: 'smoke.spec.ts',
  timeout: 15 * 60_000,
  expect: { timeout: 120_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: path.join(root, '.tmp', 'smoke-output'),
  use: {
    baseURL: `http://127.0.0.1:${SMOKE.uiPort}`,
    trace: 'retain-on-failure',
    viewport: { width: 1600, height: 1000 },
  },
  webServer: {
    command: 'node scripts/smoke-server.mjs',
    cwd: root,
    url: `http://127.0.0.1:${SMOKE.uiPort}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      TDD_FAKE_BUILDER: '1',
      TDD_HOST_PORT: String(SMOKE.hostPort),
      TDD_UI_PORT: String(SMOKE.uiPort),
      TDD_PORT_BASE: String(SMOKE.portBase),
      TDD_PROJECTS_DIR: SMOKE.projectsDir,
    },
  },
});
