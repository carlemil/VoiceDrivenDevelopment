// Smoke tests of the host UI against the fake builder. Each scenario gets its own host, ports and projects
// folder, so they can run while your real `npm run dev` is up.
//   todo: the web preset (smoke.spec.ts)
//   cli:  "Let the builder choose" with a Node command-line stack (smoke-cli.spec.ts)
import { defineConfig } from '@playwright/test';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
export const SMOKE = {
  hostPort: 4820,
  uiPort: 4821,
  portBase: 4960,
  projectsDir: path.join(root, '.tmp', 'smoke-projects'),
};
export const SMOKE_CLI = {
  hostPort: 4822,
  uiPort: 4823,
  portBase: 5060,
  projectsDir: path.join(root, '.tmp', 'smoke-projects-cli'),
};

const server = (s: typeof SMOKE, scenario: string) => ({
  command: 'node scripts/smoke-server.mjs',
  cwd: root,
  url: `http://127.0.0.1:${s.uiPort}/`,
  reuseExistingServer: false,
  timeout: 120_000,
  stdout: 'pipe' as const,
  stderr: 'pipe' as const,
  env: {
    TDD_FAKE_BUILDER: '1',
    TDD_FAKE_SCENARIO: scenario,
    TDD_HOST_PORT: String(s.hostPort),
    TDD_UI_PORT: String(s.uiPort),
    TDD_PORT_BASE: String(s.portBase),
    TDD_PROJECTS_DIR: s.projectsDir,
  },
});

export default defineConfig({
  testDir: '.',
  timeout: 15 * 60_000,
  expect: { timeout: 120_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: path.join(root, '.tmp', 'smoke-output'),
  use: {
    trace: 'retain-on-failure',
    viewport: { width: 1600, height: 1000 },
  },
  projects: [
    { name: 'todo', testMatch: 'smoke.spec.ts', use: { baseURL: `http://127.0.0.1:${SMOKE.uiPort}` } },
    { name: 'cli', testMatch: 'smoke-cli.spec.ts', use: { baseURL: `http://127.0.0.1:${SMOKE_CLI.uiPort}` } },
  ],
  webServer: [server(SMOKE, 'todo'), server(SMOKE_CLI, 'cli')],
});
