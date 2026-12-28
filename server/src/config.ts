import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostRoot = path.resolve(here, '..', '..');

function resolveClaude(): string {
  if (process.env.TDD_CLAUDE_BIN) return process.env.TDD_CLAUDE_BIN;
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(finder, ['claude'], { encoding: 'utf8' });
  const first = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    // prefer a real executable over a .cmd/.ps1 shim on Windows
    .sort((a, b) => Number(/\.exe$/i.test(b)) - Number(/\.exe$/i.test(a)))[0];
  return first || 'claude';
}

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

const projectsDir = path.resolve(process.env.TDD_PROJECTS_DIR ?? path.join(hostRoot, '.projects'));
fs.mkdirSync(projectsDir, { recursive: true });

export const config = {
  hostRoot,
  projectsDir,
  templateDir: path.join(hostRoot, 'templates', 'prototype'),
  hookScript: path.join(hostRoot, 'hooks', 'tdd-guard.mjs'),
  promptsDir: path.join(hostRoot, 'prompts'),
  fixturesDir: path.join(hostRoot, 'server', 'fixtures', 'fake-builder'),

  host: '127.0.0.1',
  apiPort: num(process.env.TDD_HOST_PORT, 4800),
  uiPort: num(process.env.TDD_UI_PORT, 4801),
  /** Four ports per project are taken from [portBase, portBase + portSpan). */
  portBase: num(process.env.TDD_PORT_BASE, 4900),
  portSpan: num(process.env.TDD_PORT_SPAN, 100),

  /** The live prototype listens on the local network too, so a phone on the same Wi-Fi can open it. TDD_LAN=0 keeps it on this computer. */
  lan: process.env.TDD_LAN !== '0',

  fakeBuilder: process.env.TDD_FAKE_BUILDER === '1',
  fakeScenario: process.env.TDD_FAKE_SCENARIO ?? 'todo',
  claudeBin: resolveClaude(),
  /** Model alias or id passed to --model; empty means Claude Code's default. */
  model: process.env.TDD_MODEL ?? '',
  /** Per-run spending cap passed to --max-budget-usd. */
  maxBudgetUsd: num(process.env.TDD_MAX_BUDGET_USD, 5),
  /** Rotate the builder conversation after this many build iterations. */
  sessionRotateAfter: num(process.env.TDD_SESSION_ROTATE, 8),

  timeouts: {
    buildMs: num(process.env.TDD_BUILD_TIMEOUT_MS, 15 * 60_000),
    testAuthorMs: num(process.env.TDD_TEST_AUTHOR_TIMEOUT_MS, 10 * 60_000),
    interviewMs: num(process.env.TDD_INTERVIEW_TIMEOUT_MS, 4 * 60_000),
    idleMs: num(process.env.TDD_IDLE_TIMEOUT_MS, 120_000),
    testRunMs: num(process.env.TDD_TEST_RUN_TIMEOUT_MS, 8 * 60_000),
    serverStartMs: 60_000,
  },
};

export type Config = typeof config;
