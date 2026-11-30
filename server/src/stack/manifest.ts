import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StackManifestSchema, type StackCommand, type StackManifest } from '@tdd/shared';
import { config } from '../config.ts';

/** The stack every project had before stacks were configurable; used when a project has no stack.json. */
export const DEFAULT_PRESET = 'web-react-express';

const presetCache = new Map<string, StackManifest>();

export function presetDir(id: string) {
  return path.join(config.hostRoot, 'presets', id);
}

export function loadPreset(id: string): StackManifest {
  let m = presetCache.get(id);
  if (!m) {
    const raw = JSON.parse(fs.readFileSync(path.join(presetDir(id), 'stack.json'), 'utf8'));
    m = StackManifestSchema.parse(raw);
    presetCache.set(id, m);
  }
  return m;
}

export function presetIds(): string[] {
  const dir = path.join(config.hostRoot, 'presets');
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'stack.json')))
    .map(d => d.name)
    .sort();
}

/**
 * The project's own stack.json as committed, or the default preset for projects made before stacks existed.
 * It is read from HEAD, never the working tree: the program the builder wrote runs with access to the project
 * folder, and neither the write hook nor the git guard sees what it does while it runs. The host commits
 * stack.json only when it writes it itself (a preset, or the stack you approved); see `Git.commitAll`.
 */
export function loadStack(projectDir: string): StackManifest {
  const head = spawnSync('git', ['show', 'HEAD:stack.json'], { cwd: projectDir, encoding: 'utf8', windowsHide: true });
  if (head.status === 0) return StackManifestSchema.parse(JSON.parse(head.stdout));
  if (!fs.existsSync(path.join(projectDir, 'stack.json'))) return loadPreset(DEFAULT_PRESET);
  throw new Error('stack.json is not committed, so the host will not use it. Commit it in the project\'s git repository if you wrote it yourself.');
}

// ---------- placeholders ----------

export interface Vars {
  ports: Record<string, number>;
  dataDir?: string;
  instance?: 'live' | 'test';
  claimId?: string;
}

/** Fills ${port.x}, ${dataDir}, ${instance}, ${claimId} and ${testOnly:value}. Unknown placeholders are an error. */
export function fill(s: string, v: Vars): string {
  return s.replace(/\$\{([^}]+)\}/g, (whole, key: string) => {
    if (key.startsWith('port.')) {
      const n = v.ports[key.slice(5)];
      if (n === undefined) throw new Error(`stack.json: no port named ${key.slice(5)} in ${s}`);
      return String(n);
    }
    if (key === 'dataDir' && v.dataDir) return v.dataDir;
    if (key === 'instance' && v.instance) return v.instance;
    if (key === 'claimId' && v.claimId) return v.claimId;
    if (key.startsWith('testOnly:')) return v.instance === 'test' ? key.slice(9) : '';
    if (key === 'files') return whole; // expanded by the test runner
    throw new Error(`stack.json: unknown placeholder ${whole} in ${s}`);
  });
}

/** Filled environment; variables whose value comes out empty are left unset. */
export function fillEnv(env: Record<string, string> | undefined, v: Vars): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(env ?? {})) {
    const f = fill(val, v);
    if (f !== '') out[k] = f;
  }
  return out;
}

/** The host's environment for a project program: no host-only TDD_* settings leak in. */
export function programEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '0', ...extra };
  delete env.NO_COLOR; // Node warns when both are set
  for (const k of Object.keys(env)) if (k.startsWith('TDD_') && !(k in extra)) delete env[k];
  delete env.ANTHROPIC_API_KEY;
  return env;
}

// ---------- finding programs ----------

function npmCli(): string {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter((p): p is string => Boolean(p && p.endsWith('.js')));
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error('Cannot find npm-cli.js next to node.exe');
  return found;
}

const pathCache = new Map<string, string | null>();

/** Forget earlier PATH lookups (after a tool was installed). */
export function forgetPathLookups() {
  pathCache.clear();
}

/** Looks a program up on PATH (where.exe on Windows). Nothing is run. */
export function findOnPath(cmd: string): string | null {
  if (pathCache.has(cmd)) return pathCache.get(cmd)!;
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(finder, [cmd], { encoding: 'utf8', windowsHide: true });
  const hits = (r.status === 0 ? r.stdout : '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  // a real executable before a .cmd/.bat shim, and never a bare extension-less file on Windows
  const rank = (p: string) => (/\.exe$/i.test(p) ? 0 : /\.(cmd|bat)$/i.test(p) ? 1 : process.platform === 'win32' ? 3 : 0);
  const best = hits.filter(h => rank(h) < 3).sort((a, b) => rank(a) - rank(b))[0] ?? findWingetPortable(cmd);
  pathCache.set(cmd, best);
  return best;
}

/**
 * winget installs some programs as "portable" packages: it unpacks them into
 * %LOCALAPPDATA%\Microsoft\WinGet\Packages\<id>\ and puts that folder on PATH, but the program keeps its release
 * name (Godot_v4.7.2-stable_win64.exe), so "godot" is never found. Look there for an .exe named after the command
 * (godot.exe, Godot_v4….exe, godot-cli.exe), preferring a console build, whose output the host can read.
 */
function findWingetPortable(cmd: string): string | null {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !/^[\w.-]+$/.test(cmd)) return null;
  const root = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
  const name = new RegExp(`^${cmd.replace(/[.-]/g, '\\$&')}(?:[_.-][^\\\\/]*)?\\.exe$`, 'i');
  const hits: string[] = [];
  const scan = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && name.test(e.name)) hits.push(full);
      else if (e.isDirectory() && depth > 0) scan(full, depth - 1);
    }
  };
  scan(root, 2);
  const score = (p: string) => (/console/i.test(path.basename(p)) ? 0 : 1);
  return hits.sort((a, b) => score(a) - score(b) || a.localeCompare(b))[0] ?? null;
}

/** Quotes one argument for cmd.exe /s /c "…". */
function cmdQuote(a: string): string {
  if (a && !/[\s"&|<>^()%!,;=]/.test(a)) return a;
  return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '"%"')}"`;
}

export interface Resolved { file: string; args: string[]; verbatim?: boolean }

/**
 * Turns a manifest command into something spawn() can start without a shell:
 * "node" and "npm" use the host's Node; *.js files run with Node; *.cmd/*.bat go through cmd.exe.
 */
export function resolveCommand(cmd: string, args: string[], cwd: string): Resolved {
  if (cmd === 'node') return { file: process.execPath, args };
  if (cmd === 'npm') return { file: process.execPath, args: [npmCli(), ...args] };
  let file: string | null;
  if (/[\\/]/.test(cmd) || cmd.startsWith('.')) {
    file = path.resolve(cwd, cmd);
    if (!fs.existsSync(file)) throw new Error(`${cmd} does not exist in the project`);
  } else {
    file = findOnPath(cmd);
    if (!file) throw new Error(`${cmd} was not found on PATH`);
  }
  if (/\.(c|m)?js$/i.test(file)) return { file: process.execPath, args: [file, ...args] };
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(file)) {
    const line = [file, ...args].map(cmdQuote).join(' ');
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
  }
  return { file, args };
}

/** A command filled in for one instance, ready for exec()/spawn(). */
export function prepare(c: StackCommand, projectDir: string, v: Vars, extraArgs?: (a: string) => string[] | undefined) {
  const cwd = c.cwd ? path.resolve(projectDir, c.cwd) : projectDir;
  const args = c.args.flatMap(a => extraArgs?.(a) ?? [fill(a, v)]);
  const r = resolveCommand(c.cmd, args, cwd);
  return { ...r, cwd, env: programEnv(fillEnv(c.env, v)), label: c.label ?? [c.cmd, ...c.args].join(' ').slice(0, 120) };
}

/** Which required programs are missing (PATH lookup only). */
export function missingRequirements(m: StackManifest): { cmd: string; why: string }[] {
  return m.requires.filter(r => r.cmd !== 'node' && r.cmd !== 'npm' && !findOnPath(r.cmd));
}

/** Where the starting files of a preset are. */
export function templateFor(m: StackManifest): string | undefined {
  return m.template ? path.resolve(config.hostRoot, m.template) : undefined;
}
