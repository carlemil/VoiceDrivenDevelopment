import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { MissingTool, StackCommand, StackManifest } from '@tdd/shared';
import { globToRegExp } from '../../../hooks/rules.mjs';
import { fill, findOnPath, forgetPathLookups, type Vars } from './manifest.ts';

/** Hash of the normalised manifest; an approval names it, so what you approved is exactly what runs. */
export function hashManifest(m: StackManifest): string {
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon((v as Record<string, unknown>)[k])]))
    : v;
  return createHash('sha256').update(JSON.stringify(canon(m))).digest('hex').slice(0, 16);
}

const inside = (rel: string) => {
  if (!rel || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return false;
  const n = path.posix.normalize(rel.replace(/\\/g, '/'));
  return n !== '..' && !n.startsWith('../');
};

/**
 * Checks a builder-written manifest before it is shown to you: every placeholder resolves, every regular
 * expression compiles, every path stays inside the project and a preview URL is on this machine.
 * Problems go back to the builder in the same round.
 */
export function validateManifest(m: StackManifest): string[] {
  const problems: string[] = [];
  const ports = Object.fromEntries(m.ports.map((p, i) => [p, 40000 + i]));
  const v: Vars = { ports, dataDir: 'D:/data', instance: 'test', claimId: 'C-0001' };
  const tryFill = (where: string, s: string) => {
    try { fill(s, v); } catch (err) { problems.push(`${where}: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const command = (where: string, c: StackCommand) => {
    tryFill(`${where}.cmd`, c.cmd);
    c.args.forEach((a, i) => tryFill(`${where}.args[${i}]`, a));
    for (const [k, val] of Object.entries(c.env ?? {})) tryFill(`${where}.env.${k}`, val);
    if (c.cwd && !inside(c.cwd)) problems.push(`${where}.cwd must be a folder inside the project`);
    if (/[\\/]/.test(c.cmd) && !inside(c.cmd)) problems.push(`${where}.cmd: a program given as a path must be inside the project`);
  };
  const regex = (where: string, pattern: string | undefined) => {
    if (pattern === undefined) return;
    try { new RegExp(pattern.split('${claimId}').join('C-0001')); } catch (err) { problems.push(`${where}: not a valid regular expression (${err instanceof Error ? err.message : String(err)})`); }
  };
  const globs = (where: string, list: string[]) => list.forEach((g, i) => {
    if (!inside(g.replace(/\*\*/g, 'x').replace(/\*/g, 'x'))) problems.push(`${where}[${i}]: "${g}" must stay inside the project`);
    try { globToRegExp(g); } catch { problems.push(`${where}[${i}]: "${g}" is not a valid pattern`); }
  });

  if (m.template) problems.push('template is for the host\'s presets; leave it out');
  m.requires.forEach((r, i) => { if (r.install) command(`requires[${i}].install`, r.install); });
  m.install.steps.forEach((c, i) => command(`install.steps[${i}]`, c));
  m.install.once.forEach((c, i) => command(`install.once[${i}]`, c));
  if (m.install.marker && !inside(m.install.marker)) problems.push('install.marker must be a path inside the project');
  if (m.dependencies && !inside(m.dependencies.file)) problems.push('dependencies.file must be inside the project');
  m.check.forEach((c, i) => command(`check[${i}]`, c));
  m.checkTests.forEach((c, i) => command(`checkTests[${i}]`, c));
  const ids = new Set<string>();
  m.processes.forEach((p, i) => {
    command(`processes[${i}]`, p);
    if (ids.has(p.id)) problems.push(`processes[${i}]: id ${p.id} is used twice`);
    ids.add(p.id);
    const r = p.ready;
    if (r && 'logLine' in r) regex(`processes[${i}].ready.logLine`, r.logLine);
    if (r && 'port' in r && !m.ports.includes(r.port)) problems.push(`processes[${i}].ready.port: no port named ${r.port}`);
    if (r && 'http' in r) tryFill(`processes[${i}].ready.http`, r.http);
  });
  if (m.preview.kind === 'url') {
    tryFill('preview.url', m.preview.url);
    try {
      const u = new URL(fill(m.preview.url, v));
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) problems.push('preview.url must be on 127.0.0.1');
    } catch { problems.push('preview.url is not a URL'); }
  }
  if (m.preview.kind === 'window' && !m.processes.length) problems.push('preview "window" needs a process that opens the window');
  command('test.command', m.test.command);
  if (!m.test.command.args.includes('${files}')) problems.push('test.command.args must contain "${files}" (the host passes the test files to run there)');
  if (m.test.report.file && !inside(m.test.report.file)) problems.push('test.report.file must be inside the project');
  if (m.test.report.format !== 'tap' && !m.test.report.file) problems.push(`test.report.file is required for ${m.test.report.format} reports`);
  globs('test.files', m.test.files);
  if (m.observe) command('observe', m.observe);
  for (const key of ['app', 'tests', 'locators', 'contracts', 'harness', 'never', 'hostManaged'] as const) globs(`paths.${key}`, m.paths[key]);
  if (!m.paths.app.length) problems.push('paths.app is empty: the builder could not write the program');
  if (!m.paths.tests.length) problems.push('paths.tests is empty: no tests could be written');
  if (m.paths.locatorFile && !inside(m.paths.locatorFile.split('${claimId}').join('C-0001'))) problems.push('paths.locatorFile must be inside the project');
  regex('lint.titlePattern', m.lint.titlePattern);
  regex('lint.importPattern', m.lint.importPattern);
  m.lint.importAllow.forEach((p, i) => regex(`lint.importAllow[${i}]`, p));
  m.lint.importDeny.forEach((p, i) => regex(`lint.importDeny[${i}]`, p));
  regex('lint.handlePattern', m.lint.handlePattern);
  if (m.lint.handlePattern && !m.paths.contracts.length) problems.push('lint.handlePattern needs a contract file in paths.contracts to check handles against');
  m.lint.forbidden.forEach((r, i) => regex(`lint.forbidden[${i}]`, r.pattern));
  m.lint.required.forEach((r, i) => regex(`lint.required[${i}]`, r.pattern));
  m.ignore.forEach((g, i) => {
    // a negation could un-ignore the host's own folders (.data/, .tmp/, tdd/) and get them committed
    if (g.trim().startsWith('!')) problems.push(`ignore[${i}]: "${g}" may not start with "!"; list only build output and caches`);
  });
  m.ignore.forEach((g, i) => { if (!inside(g.replace(/^\//, '').replace(/\*/g, 'x'))) problems.push(`ignore[${i}]: "${g}" must stay inside the project`); });
  return problems;
}

/** The programs the stack needs that are not on PATH (lookup only; nothing is run). */
export function missingTools(m: StackManifest): MissingTool[] {
  return m.requires
    .filter(r => r.cmd !== 'node' && r.cmd !== 'npm' && !findOnPath(r.cmd))
    .map(r => ({ cmd: r.cmd, why: r.why, install: r.install ? { cmd: r.install.cmd, args: r.install.args } : undefined }));
}

/**
 * After an installer ran, this process still has the PATH it started with. Read the current machine and user
 * PATH from the registry so newly installed programs are found, and forget earlier lookups.
 */
export function refreshPath() {
  forgetPathLookups();
  if (process.platform !== 'win32') return;
  const read = (key: string) => {
    const r = spawnSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true });
    const m = r.status === 0 ? r.stdout.match(/Path\s+REG(?:_EXPAND)?_SZ\s+(.*)/i) : null;
    return m ? m[1].trim().replace(/%([^%]+)%/g, (w, n: string) => process.env[n] ?? w) : '';
  };
  const machine = read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment');
  const user = read('HKCU\\Environment');
  // Windows puts app execution aliases (winget, Store apps) in %LOCALAPPDATA%\Microsoft\WindowsApps and adds it
  // to a new user's PATH, but an edited PATH often loses it; without it an install with winget cannot start
  const aliases = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps') : '';
  const parts = [...machine.split(';'), ...user.split(';'), ...(process.env.Path ?? process.env.PATH ?? '').split(';')]
    .map(s => s.trim()).filter(Boolean);
  if (aliases && fs.existsSync(aliases)) parts.push(aliases);
  const seen = new Set<string>();
  const merged = parts.filter(s => { const k = s.replace(/[\\/]+$/, '').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).join(';');
  process.env.Path = merged;
  process.env.PATH = merged;
}
