import fs from 'node:fs';
import path from 'node:path';
import type { ClaimId, StackManifest, TestResult } from '@tdd/shared';
import { matchAny } from '../../../hooks/rules.mjs';
import { config } from '../config.ts';
import type { Project } from '../projects/manager.ts';
import { StackInstance } from '../runtime/instance.ts';
import { prepare, type Vars } from '../stack/manifest.ts';
import { exec } from '../util/proc.ts';

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const claimOf = (title: string) => (title.match(/\[(C-\d{4,})\]/)?.[1] ?? null) as ClaimId | null;

/** Test files currently in the project (project-relative, forward slashes), per the stack's globs. */
export function testFiles(projectDir: string, stack: StackManifest): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = path.join(projectDir, rel);
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!['node_modules', '.git', '.tmp', '.data', 'tdd'].includes(e.name)) walk(r);
      } else if (matchAny(r, stack.test.files)) out.push(r);
    }
  };
  walk('');
  return out.sort();
}

/** Whether the stack's tests run against a separate running copy of the program. */
const usesInstance = (stack: StackManifest) => stack.test.useTestInstance ?? stack.processes.length > 0;

/** Starts the separate test instance (if the stack has one), runs fn, and always stops it again. */
export async function withTestInstance<T>(project: Project, fn: (inst: StackInstance | undefined) => Promise<T>): Promise<T> {
  const stack = project.stack;
  if (!usesInstance(stack)) return fn(undefined);
  const ports = await project.instancePorts();
  const inst = new StackInstance({
    projectDir: project.dir, kind: 'test', stack, ports: ports.test, startTimeoutMs: config.timeouts.serverStartMs,
  });
  fs.rmSync(inst.dataDir, { recursive: true, force: true });
  try {
    await inst.start();
    return await fn(inst);
  } finally {
    await inst.stop();
  }
}

export interface SuiteRun { results: TestResult[]; error?: string; output: string }

async function vars(project: Project, inst: StackInstance | undefined): Promise<Vars> {
  return { ports: inst?.ports ?? (await project.instancePorts()).test, dataDir: inst?.dataDir, instance: 'test' };
}

/** Runs the stack's test command. `files` limits the run to some test files. */
export async function runTests(project: Project, inst: StackInstance | undefined, files: string[] = [], onLine?: (l: string) => void): Promise<SuiteRun> {
  const t = project.stack.test;
  const reportFile = t.report.file ? path.join(project.dir, t.report.file) : undefined;
  if (reportFile) fs.rmSync(reportFile, { force: true });
  const c = prepare(t.command, project.dir, await vars(project, inst), a => (a === '${files}' ? files : undefined));
  const timeoutMs = t.command.timeoutMs ?? config.timeouts.testRunMs;
  const r = await exec(c.file, c.args, {
    cwd: c.cwd, env: c.env, timeoutMs, windowsVerbatimArguments: c.verbatim,
    onLine: (l) => { if (l.trim()) onLine?.(l.replace(ANSI, '')); },
  });
  await inst?.settle();
  const output = (r.stdout + r.stderr).replace(ANSI, '');
  if (r.timedOut) return { results: [], error: `Test run timed out after ${timeoutMs / 1000}s`, output };
  let text: string;
  if (reportFile) {
    if (!fs.existsSync(reportFile)) return { results: [], error: `The test run produced no report (exit ${r.code}):\n${output.slice(-3000)}`, output };
    text = fs.readFileSync(reportFile, 'utf8');
  } else {
    text = r.stdout.replace(ANSI, '');
  }
  const prefix = t.report.pathPrefix ?? '';
  try {
    const parsed = t.report.format === 'playwright-json' ? parsePlaywright(text, prefix)
      : t.report.format === 'junit' ? parseJunit(text, prefix)
      : parseTap(text);
    if (!parsed.results.length && r.code !== 0 && !parsed.error) {
      parsed.error = `The test command failed (exit ${r.code}) and reported no tests:\n${output.slice(-3000)}`;
    }
    return { ...parsed, output };
  } catch (err) {
    return { results: [], error: `Could not read the test report: ${err instanceof Error ? err.message : String(err)}\n${output.slice(-2000)}`, output };
  }
}

// ---------- report formats ----------

interface PwResult { status: string; error?: { message?: string }; errors?: { message?: string }[] }
interface PwSpec { title: string; file: string; tests: { results: PwResult[] }[] }
interface PwSuite { specs?: PwSpec[]; suites?: PwSuite[] }

export function parsePlaywright(text: string, prefix: string): { results: TestResult[]; error?: string } {
  const report = JSON.parse(text) as { suites?: PwSuite[]; errors?: { message?: string }[] };
  const results: TestResult[] = [];
  const collect = (suite: PwSuite) => {
    for (const spec of suite.specs ?? []) {
      const last = spec.tests[0]?.results.at(-1);
      const raw = last?.status ?? 'skipped';
      const msg = last?.error?.message ?? last?.errors?.map(e => e.message).join('\n');
      results.push({
        claimId: claimOf(spec.title),
        file: `${prefix}${spec.file.replace(/\\/g, '/')}`,
        title: spec.title,
        status: raw === 'passed' ? 'passed' : raw === 'skipped' ? 'skipped' : 'failed',
        error: msg ? msg.replace(ANSI, '').slice(0, 4000) : undefined,
      });
    }
    for (const s of suite.suites ?? []) collect(s);
  };
  for (const s of report.suites ?? []) collect(s);
  const top = (report.errors ?? []).map(e => e.message ?? '').filter(Boolean).join('\n').replace(ANSI, '');
  return { results, error: top ? top.slice(0, 4000) : undefined };
}

const xmlText = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`));
  return m ? xmlText(m[2] ?? m[3] ?? '') : undefined;
};

/** JUnit XML, as written by most test runners (JUnit, pytest, cargo-nextest, GUT, node --test …). */
export function parseJunit(text: string, prefix: string): { results: TestResult[]; error?: string } {
  const results: TestResult[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of text.matchAll(re)) {
    const open = `<testcase${m[1]}>`;
    const body = m[3] ?? '';
    const name = attr(open, 'name') ?? '';
    const classname = attr(open, 'classname') ?? '';
    const title = claimOf(name) ? name : claimOf(classname) ? `${classname} ${name}`.trim() : name;
    const fail = body.match(/<(failure|error)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/);
    const skipped = /<skipped\b/.test(body);
    const msg = fail ? [attr(`<x${fail[2]}>`, 'message'), xmlText(fail[4] ?? '')].filter(Boolean).join('\n') : undefined;
    const file = attr(open, 'file');
    results.push({
      claimId: claimOf(title),
      file: file ? `${prefix}${file.replace(/\\/g, '/')}` : '',
      title,
      status: fail ? 'failed' : skipped ? 'skipped' : 'passed',
      error: msg ? msg.slice(0, 4000) : undefined,
    });
  }
  return { results };
}

/** TAP 13/14: "ok 1 - [C-0001] …" / "not ok 2 - …", with YAML diagnostics after a failure. */
export function parseTap(text: string): { results: TestResult[]; error?: string } {
  const results: TestResult[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*(not ok|ok)\b\s*\d*\s*(?:-\s*)?(.*?)(\s+#\s*(SKIP|TODO)\b.*)?$/i);
    if (!m) continue;
    const title = m[2].trim();
    const diag: string[] = [];
    if (/^\s*---\s*$/.test(lines[i + 1] ?? '')) {
      for (i += 2; i < lines.length && !/^\s*\.\.\.\s*$/.test(lines[i]); i++) diag.push(lines[i]);
    }
    results.push({
      claimId: claimOf(title),
      file: '',
      title,
      status: m[4] ? 'skipped' : m[1].toLowerCase() === 'ok' ? 'passed' : 'failed',
      error: m[1].toLowerCase() === 'ok' ? undefined : diag.join('\n').slice(0, 4000) || undefined,
    });
  }
  // node --test nests subtests; a parent line repeats its children, keep the ones that name a claim
  const named = results.filter(r => r.claimId);
  return { results: named.length ? dedupe(named) : results };
}

function dedupe(rs: TestResult[]): TestResult[] {
  const seen = new Map<string, TestResult>();
  for (const r of rs) {
    const prev = seen.get(r.title);
    if (!prev || (prev.status === 'passed' && r.status === 'failed')) seen.set(r.title, r);
  }
  return [...seen.values()];
}

// ---------- observe ----------

/** The stack's text picture of the running test instance, for test authors and repairers. */
export async function observe(project: Project, inst: StackInstance | undefined): Promise<{ title: string; text: string } | undefined> {
  const o = project.stack.observe;
  if (!o) return undefined;
  // Tests that start the program themselves (useTestInstance: false) leave nothing on the test ports to look at,
  // so start a short-lived test instance just for the snapshot.
  if (!inst && project.stack.processes.length && !usesInstance(project.stack)) {
    const ports = await project.instancePorts();
    const temp = new StackInstance({ projectDir: project.dir, kind: 'test', stack: project.stack, ports: ports.test, startTimeoutMs: config.timeouts.serverStartMs });
    fs.rmSync(temp.dataDir, { recursive: true, force: true });
    try {
      await temp.start();
      return await observe(project, temp);
    } catch (err) {
      return { title: o.title, text: `(snapshot failed: could not start the program: ${err instanceof Error ? err.message : String(err)})` };
    } finally {
      await temp.stop();
    }
  }
  try {
    const c = prepare(o, project.dir, await vars(project, inst));
    const r = await exec(c.file, c.args, { cwd: c.cwd, env: c.env, timeoutMs: o.timeoutMs ?? 60_000, windowsVerbatimArguments: c.verbatim });
    return { title: o.title, text: r.code === 0 ? r.stdout : `(snapshot failed: ${(r.stderr || r.stdout).slice(-500)})` };
  } catch (err) {
    return { title: o.title, text: `(snapshot failed: ${err instanceof Error ? err.message : String(err)})` };
  }
}
