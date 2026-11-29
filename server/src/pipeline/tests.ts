import fs from 'node:fs';
import path from 'node:path';
import type { ClaimId, TestResult } from '@tdd/shared';
import { config } from '../config.ts';
import type { Project } from '../projects/manager.ts';
import { PrototypeInstance } from '../runtime/procs.ts';
import { exec } from '../util/proc.ts';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Spec files currently in the project (project-relative, forward slashes). */
export function specFiles(projectDir: string): string[] {
  const out: string[] = [];
  for (const sub of ['tests/e2e', 'tests/api']) {
    const dir = path.join(projectDir, sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir, { recursive: true }) as string[]) {
      if (/\.spec\.ts$/.test(f)) out.push(`${sub}/${f.replace(/\\/g, '/')}`);
    }
  }
  return out.sort();
}

/** Starts the separate test instance of the prototype, runs fn, and always stops it again. */
export async function withTestInstance<T>(project: Project, fn: (inst: PrototypeInstance) => Promise<T>): Promise<T> {
  const ports = project.session.data.ports ?? (await project.ensurePorts());
  const inst = new PrototypeInstance({
    projectDir: project.dir,
    kind: 'test',
    web: ports.testWeb,
    api: ports.testApi,
    respawnApi: true,
    startTimeoutMs: config.timeouts.serverStartMs,
  });
  fs.rmSync(inst.dataDir, { recursive: true, force: true });
  try {
    await inst.start();
    return await fn(inst);
  } finally {
    await inst.stop();
  }
}

interface PwResult { status: string; error?: { message?: string }; errors?: { message?: string }[] }
interface PwTest { results: PwResult[]; status?: string }
interface PwSpec { title: string; file: string; tests: PwTest[] }
interface PwSuite { title: string; file?: string; specs?: PwSpec[]; suites?: PwSuite[] }

function collect(suite: PwSuite, out: TestResult[]) {
  for (const spec of suite.specs ?? []) {
    const t = spec.tests[0];
    const last = t?.results.at(-1);
    const raw = last?.status ?? 'skipped';
    const status: TestResult['status'] = raw === 'passed' ? 'passed' : raw === 'skipped' ? 'skipped' : 'failed';
    const msg = last?.error?.message ?? last?.errors?.map(e => e.message).join('\n');
    out.push({
      claimId: (spec.title.match(/\[(C-\d{4,})\]/)?.[1] ?? null) as ClaimId | null,
      file: `tests/${spec.file.replace(/\\/g, '/')}`,
      title: spec.title,
      status,
      error: msg ? msg.replace(ANSI, '').slice(0, 4000) : undefined,
    });
  }
  for (const s of suite.suites ?? []) collect(s, out);
}

export interface SuiteRun { results: TestResult[]; error?: string; output: string }

/** Runs Playwright against a running test instance. `files` limits the run to some specs. */
export async function runPlaywright(project: Project, inst: PrototypeInstance, files: string[] = [], onLine?: (l: string) => void): Promise<SuiteRun> {
  const reportFile = path.join(project.dir, '.tmp', 'test-results.json');
  fs.rmSync(reportFile, { force: true });
  const cli = path.join(project.dir, 'node_modules', '@playwright', 'test', 'cli.js');
  const args = [cli, 'test', '-c', 'tests/playwright.config.ts', ...files];
  const env: NodeJS.ProcessEnv = { ...process.env, TDD_TEST_WEB_PORT: String(inst.opts.web), TDD_TEST_API_PORT: String(inst.opts.api), FORCE_COLOR: '0' };
  const r = await exec(process.execPath, args, {
    cwd: project.dir,
    env,
    timeoutMs: config.timeouts.testRunMs,
    onLine: (l) => { if (l.trim()) onLine?.(l.replace(ANSI, '')); },
  });
  await inst.settle();
  const output = (r.stdout + r.stderr).replace(ANSI, '');
  if (r.timedOut) return { results: [], error: `Test run timed out after ${config.timeouts.testRunMs / 1000}s`, output };
  if (!fs.existsSync(reportFile)) return { results: [], error: `Playwright produced no report (exit ${r.code}):\n${output.slice(-3000)}`, output };
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as { suites?: PwSuite[]; errors?: { message?: string }[] };
  const results: TestResult[] = [];
  for (const s of report.suites ?? []) collect(s, results);
  const topErrors = (report.errors ?? []).map(e => e.message ?? '').filter(Boolean).join('\n').replace(ANSI, '');
  return { results, error: topErrors ? topErrors.slice(0, 4000) : undefined, output };
}

/** ARIA snapshot of the running instance's page body, taken with the project's own Playwright. */
export async function ariaSnapshot(project: Project, webPort: number): Promise<string> {
  const script = path.join(project.dir, '.tmp', 'aria-snapshot.mjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, [
    "import { chromium } from '@playwright/test';",
    'const browser = await chromium.launch();',
    'try {',
    '  const page = await browser.newPage();',
    `  await page.goto('http://127.0.0.1:${webPort}/', { waitUntil: 'networkidle' });`,
    "  process.stdout.write(await page.locator('body').ariaSnapshot());",
    '} finally { await browser.close(); }',
  ].join('\n'));
  const r = await exec(process.execPath, [script], { cwd: project.dir, timeoutMs: 60_000 });
  return r.code === 0 ? r.stdout : `(snapshot failed: ${r.stderr.slice(-500)})`;
}
