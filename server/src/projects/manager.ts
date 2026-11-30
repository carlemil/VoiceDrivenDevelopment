import fs from 'node:fs';
import path from 'node:path';
import { restartableProcess, testPortKey, type Actor, type EventBody, type LogEvent, type OutputLine, type Phase, type PreviewInfo, type ProgressLine, type ProjectState, type ProjectSummary, type StackManifest, type ImportSourceInfo } from '@tdd/shared';
import { config } from '../config.ts';
import { hub } from '../ws.ts';
import { exec } from '../util/proc.ts';
import { EventLog } from './log.ts';
import { SessionStore } from './session.ts';
import { Git } from './git.ts';
import { reduce } from './state.ts';
import { renderDecisions } from './decisions.ts';
import { ApiLogStore, parseApiLine } from '../runtime/apiLog.ts';
import { StackInstance } from '../runtime/instance.ts';
import { allocatePorts } from '../runtime/ports.ts';
import { busyProjectNames, forgetOrchestrator, orchestratorFor } from '../pipeline/orchestrator.ts';
import { classifySource, describeSource, suggestName } from './importSource.ts';
import { missingTools, refreshPath } from '../stack/validate.ts';
import { DEFAULT_PRESET, fill, loadPreset, loadStack, prepare, presetIds, templateFor } from '../stack/manifest.ts';

/**
 * A project name is a folder under .projects, a URL path segment and part of every path the stack's tools run in.
 * So: lowercase letters, digits, dashes, underscores and dots, starting with a letter or digit and not ending in a
 * dot (Windows drops it), max 40. Lowercase because Windows folder names ignore case, so `Todo` and `todo` would be
 * one folder but two projects. Spaces and other punctuation break URLs and many build tools' path handling.
 */
const NAME_SHAPE = /^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9_-])?$/;
/** Windows device names, reserved with any extension (`nul.notes` too). */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/;
export const NAME_RULE = 'Project names use lowercase letters, digits, dashes, underscores and dots (not at the end), max 40 characters.';
export const NAME_RE = { test: (name: string) => NAME_SHAPE.test(name) && !RESERVED.test(name) };

/** Install commands that run once per host process (e.g. a browser download), by their label. */
const onceDone = new Set<string>();

/** "auto": the builder proposes the stack in a setup round; otherwise a preset id. */
export const AUTO_STACK = 'auto';

/** Host-written files for a project whose stack the builder chooses. */
const AUTO_CLAUDE_MD = `# Project conventions

This folder is a program built through VoiceDrivenDevelopment. A host program runs you; it installs, checks, starts
and tests the program with the commands in stack.json, which only the user can change.

The user message of every run carries the authoritative decisions and the task. Obey them over anything you infer
from the code. You cannot run commands. Write only the files your current step allows; other edits are reverted.
`;
const BASE_IGNORE = ['.data/', '.tmp/', 'tdd/'];

/** Folders an import from a plain folder leaves behind: other repositories and installed packages anywhere, the host's own folders at the top. */
const COPY_SKIP_ANYWHERE = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);
const COPY_SKIP_TOP = new Set(['tdd', '.data', '.tmp']);

/** Copies a folder for Import project, without symlinks or the folders above. The source is only read. */
async function copyFolder(from: string, to: string) {
  await fs.promises.cp(from, to, {
    recursive: true,
    errorOnExist: true,
    filter: async (src) => {
      const rel = path.relative(from, src);
      if (!rel) return true;
      const parts = rel.split(path.sep);
      if (parts.some(x => COPY_SKIP_ANYWHERE.has(x)) || COPY_SKIP_TOP.has(parts[0])) return false;
      return !(await fs.promises.lstat(src)).isSymbolicLink();
    },
  });
}

/**
 * Puts the host's files around imported code without losing the project's own:
 * - a stack.json becomes stack.imported.json, since only a stack you approve may be stack.json (the builder sees
 *   it as a hint);
 * - CLAUDE.md gets the host's conventions first, with the project's own notes kept below them;
 * - .gitignore keeps its lines and gains the host's folders.
 */
function adoptHostFiles(dir: string) {
  const stack = path.join(dir, 'stack.json');
  if (fs.existsSync(stack)) fs.renameSync(stack, path.join(dir, 'stack.imported.json'));
  const claude = path.join(dir, 'CLAUDE.md');
  const own = fs.existsSync(claude) ? fs.readFileSync(claude, 'utf8').trim() : '';
  fs.writeFileSync(claude, own ? `${AUTO_CLAUDE_MD}\n## The project's own notes (from before the import)\n\n${own}\n` : AUTO_CLAUDE_MD);
  const gi = path.join(dir, '.gitignore');
  const have = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  const lines = have.split(/\r?\n/).map(l => l.trim());
  const add = BASE_IGNORE.filter(g => !lines.includes(g) && !lines.includes(g.replace(/\/$/, '')) && !lines.includes(`/${g}`));
  if (add.length) fs.writeFileSync(gi, `${have}${have && !have.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
}
const OUTPUT_KEEP = 500;

/** One project under .projects/<name>. Owns its log, git repo and live prototype instance. */
export class Project {
  readonly dir: string;
  readonly log: EventLog;
  readonly session: SessionStore;
  readonly git: Git;
  readonly apiLog: ApiLogStore;
  live?: StackInstance;
  private stackCache?: StackManifest;
  phase: Phase = 'idle';
  phaseDetail?: string;
  phaseSince = new Date().toISOString();
  lastActivity?: ProgressLine;
  lastError?: string;
  failedPhase?: Phase;
  /** Log seq the running build has already taken in (utterances after it are still queued). */
  buildCutoff = 0;
  /** Resolves when the stack's install steps have finished. */
  ready: Promise<void> = Promise.resolve();
  /** Resolves when the first start of the live prototype has finished (or failed). */
  started: Promise<void> = Promise.resolve();
  private cached?: ProjectState;
  /** Recent output of the live instance's processes (newest last). */
  readonly output: OutputLine[] = [];

  constructor(readonly name: string) {
    this.dir = path.join(config.projectsDir, name);
    this.log = new EventLog(this.dir);
    this.session = new SessionStore(this.dir);
    this.git = new Git(this.dir);
    this.apiLog = new ApiLogStore(this.dir);
  }

  get iteration(): number {
    return this.session.data.iteration ?? 0;
  }

  nextIteration(): number {
    const n = this.iteration + 1;
    this.session.update({ iteration: n });
    return n;
  }

  append(body: EventBody, actor: Actor = 'host'): LogEvent {
    const ev = this.log.append(body, actor, this.iteration);
    this.cached = undefined;
    this.persistViews();
    hub.broadcast({ kind: 'event', project: this.name, event: ev });
    this.pushState();
    return ev;
  }

  state(): ProjectState {
    this.cached ??= reduce(this.name, this.log.all());
    return {
      ...this.cached,
      iteration: Math.max(this.cached.iteration, this.iteration),
      phase: this.phase,
      phaseDetail: this.phaseDetail,
      phaseSince: this.phaseSince,
      lastActivity: this.lastActivity,
      lastError: this.lastError,
      failedPhase: this.phase === 'error' ? this.failedPhase : undefined,
      queuedUtterances: this.pendingUtterances().length,
      queued: this.pendingUtterances().map(e => ({ seq: e.seq, ts: e.ts, text: e.type === 'utterance' ? e.text : '' })),
      ports: this.session.data.ports ?? this.cached.ports,
      stackName: this.cached.needsStack ? undefined : (this.cached.stackName ?? this.stackNameSafe()),
      preview: this.preview(),
    };
  }

  private stackNameSafe(): string | undefined {
    try { return this.stack.name; } catch { return undefined; }
  }

  /** What the Prototype panel shows. */
  private preview(): PreviewInfo {
    if (this.needsStack()) return { kind: 'none', running: false };
    let m: StackManifest;
    try { m = this.stack; } catch { return { kind: 'none', running: false }; }
    const running = Boolean(this.live?.running && m.processes.length);
    const restartLabel = restartableProcess(m.processes)?.label;
    if (m.preview.kind !== 'url') return { kind: m.preview.kind, running, restartLabel };
    const ports = this.session.data.ports ?? {};
    let url: string | undefined;
    try { url = fill(m.preview.url, { ports, instance: 'live' }); } catch { url = undefined; }
    return { kind: 'url', url, running, restartLabel };
  }

  /** seq of the newest log entry a successful build has taken into account. */
  lastBuildInputSeq(): number {
    const builds = this.log.all().filter(e => e.type === 'build');
    const last = builds.at(-1);
    return last && last.type === 'build' ? last.inputSeq : 0;
  }

  /** Utterances no build has taken in yet. */
  pendingUtterances() {
    const after = Math.max(this.lastBuildInputSeq(), this.buildCutoff);
    return this.log.all().filter(e => e.type === 'utterance' && e.seq > after);
  }

  private persistViews() {
    const s = this.state();
    fs.writeFileSync(path.join(this.dir, 'tdd', 'state.json'), JSON.stringify(s, null, 2));
    fs.writeFileSync(path.join(this.dir, 'tdd', 'DECISIONS.md'), renderDecisions(s));
  }

  decisionsMarkdown(): string {
    return renderDecisions(this.state());
  }

  pushState() {
    hub.broadcast({ kind: 'state', project: this.name, state: this.state() });
  }

  setPhase(phase: Phase, detail?: string) {
    if (phase !== this.phase) {
      this.phaseSince = new Date().toISOString();
      this.lastActivity = undefined;
    }
    this.phase = phase;
    this.phaseDetail = detail;
    if (phase !== 'error') this.lastError = undefined;
    this.pushState();
    projects.broadcastList();
  }

  fail(message: string) {
    this.lastError = message;
    if (this.phase !== 'error') this.failedPhase = this.phase;
    this.phase = 'error';
    this.phaseSince = new Date().toISOString();
    this.phaseDetail = undefined;
    this.pushState();
    projects.broadcastList();
  }

  progress(runId: string, type: ProgressLine['type'], text: string) {
    const line = { ts: new Date().toISOString(), type, text };
    if (type !== 'text' || text.length < 400) this.lastActivity = line;
    hub.broadcast({ kind: 'progress', project: this.name, runId, line });
  }

  summary(): ProjectSummary {
    return { name: this.name, iteration: this.iteration, phase: this.phase };
  }

  // ---------- setup ----------

  /** How to work with this project (its stack.json, or the default preset for older projects). */
  get stack(): StackManifest {
    if (this.needsStack()) throw new Error('This project has no approved stack yet.');
    this.stackCache ??= loadStack(this.dir);
    return this.stackCache;
  }

  /** A project whose stack the builder chooses, before you approved one. */
  needsStack(): boolean {
    this.cached ??= reduce(this.name, this.log.all());
    return Boolean(this.cached.needsStack);
  }

  /** Writes the approved manifest as stack.json and adds its ignore patterns to .gitignore. */
  applyStack(m: StackManifest) {
    fs.writeFileSync(path.join(this.dir, 'stack.json'), JSON.stringify(m, null, 2) + '\n');
    const gi = path.join(this.dir, '.gitignore');
    const have = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8').split(/\r?\n/).filter(Boolean) : [];
    const add = m.ignore.filter(g => !have.includes(g));
    if (add.length) fs.writeFileSync(gi, [...have, ...add].join('\n') + '\n');
    // the stack is read from HEAD, and the commit follows in the orchestrator's queue
    this.stackCache = m;
  }

  private addOutput(proc: string, text: string) {
    const line: OutputLine = { ts: new Date().toISOString(), proc, text };
    this.output.push(line);
    if (this.output.length > OUTPUT_KEEP) this.output.splice(0, this.output.length - OUTPUT_KEEP);
    hub.broadcast({ kind: 'output', project: this.name, line });
  }

  /** Whether the stack's install steps have run (their marker path exists). */
  installed(): boolean {
    const marker = this.stack.install.marker;
    return !marker || fs.existsSync(path.join(this.dir, marker));
  }

  /** Runs the stack's install steps, then its once-per-host steps. */
  async install(runId = 'setup'): Promise<void> {
    const { steps, once } = this.stack.install;
    const vars = { ports: {}, instance: 'live' as const };
    const run = async (c: (typeof steps)[number]) => {
      const cmd = prepare(c, this.dir, vars);
      this.progress(runId, 'info', `${cmd.label} …`);
      const r = await exec(cmd.file, cmd.args, {
        cwd: cmd.cwd, env: cmd.env, windowsVerbatimArguments: cmd.verbatim,
        timeoutMs: c.timeoutMs ?? 10 * 60_000,
        onLine: (line) => { if (line.trim()) this.progress(runId, 'info', line); },
      });
      if (r.timedOut) throw new Error(`${cmd.label} timed out`);
      if (r.code !== 0) throw new Error(`${cmd.label} failed (${r.code}):
${(r.stderr || r.stdout).slice(-4000)}`);
    };
    for (const c of steps) await run(c);
    for (const c of once) {
      const key = JSON.stringify([c.cmd, c.args]);
      if (onceDone.has(key)) continue;
      await run(c);
      onceDone.add(key);
    }
    if (steps.length || once.length) this.progress(runId, 'info', 'Dependencies installed.');
  }

  // ---------- live prototype ----------

  async ensurePorts() {
    const claimed = new Set<number>([config.apiPort, config.uiPort]);
    for (const p of projects.loaded()) {
      if (p === this || !p.session.data.ports) continue;
      Object.values(p.session.data.ports).forEach(n => claimed.add(n));
    }
    const ports = await allocatePorts(config.portBase, config.portSpan, claimed, this.stack.ports, this.session.data.ports);
    this.session.update({ ports });
    return ports;
  }

  /** The named ports of the live and the test instance. */
  async instancePorts(): Promise<{ live: Record<string, number>; test: Record<string, number> }> {
    const all = this.session.data.ports && this.stack.ports.every(n => this.session.data.ports![testPortKey(n)] !== undefined)
      ? this.session.data.ports
      : await this.ensurePorts();
    const live: Record<string, number> = {};
    const test: Record<string, number> = {};
    for (const n of this.stack.ports) { live[n] = all[n]; test[n] = all[testPortKey(n)]; }
    return { live, test };
  }

  async startLive() {
    await this.ready;
    await this.ensurePorts();
    const ports = await this.instancePorts();
    await this.live?.stop();
    const stack = this.stack;
    const inst: StackInstance = new StackInstance({
      projectDir: this.dir,
      kind: 'live',
      stack,
      ports: ports.live,
      startTimeoutMs: config.timeouts.serverStartMs,
      showWindows: stack.preview.kind === 'window',
      onLine: (proc, line) => {
        const prefix = stack.processes.find(d => d.id === proc)?.apiLogPrefix;
        const entry = prefix ? parseApiLine(line, prefix) : undefined;
        if (entry) {
          this.apiLog.add(entry);
          hub.broadcast({ kind: 'api_log', project: this.name, entry });
        } else if (line.trim()) {
          this.addOutput(proc, line);
        }
      },
      onExit: (proc, code) => {
        if (this.live !== inst) return;
        this.addOutput('host', `${proc} exited${code === null ? '' : ` with code ${code}`}`);
        this.pushState();
      },
    });
    this.live = inst;
    try {
      await this.live.start();
    } catch (err) {
      await this.live.stop();
      throw err;
    }
    this.append({ type: 'servers', live: ports.live, test: ports.test, action: 'start' });
    hub.broadcast({ kind: 'reload', project: this.name });
  }

  /** Restarts the process the stack marks restartable (the API in the web preset). Returns its new pid. */
  async restartLive(): Promise<number | undefined> {
    const live = this.live;
    if (!live) {
      await this.startLive();
      const started = this.live as StackInstance | undefined;
      return started?.pidOf(started.restartable?.id ?? '');
    }
    const id = live.restartable?.id;
    await live.restart(id);
    const ports = await this.instancePorts();
    this.append({ type: 'servers', live: ports.live, test: ports.test, action: 'restart_api' });
    return id ? live.pidOf(id) : undefined;
  }

  async stopLive() {
    await this.live?.stop();
    this.live = undefined;
    this.pushState();
  }
}

class ProjectRegistry {
  private readonly map = new Map<string, Project>();

  loaded(): Project[] {
    return [...this.map.values()];
  }

  list(): ProjectSummary[] {
    const names = fs.readdirSync(config.projectsDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && NAME_RE.test(d.name) && fs.existsSync(path.join(config.projectsDir, d.name, 'tdd', 'log.jsonl')))
      .map(d => d.name)
      .sort();
    return names.map(n => this.map.get(n)?.summary() ?? { name: n, iteration: this.peekIteration(n), phase: 'idle' as Phase });
  }

  private peekIteration(name: string): number {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(config.projectsDir, name, 'tdd', 'session.json'), 'utf8')) as { iteration?: number };
      return s.iteration ?? 0;
    } catch {
      return 0;
    }
  }

  broadcastList() {
    hub.broadcast({ kind: 'projects', projects: this.list() });
  }

  exists(name: string) {
    return fs.existsSync(path.join(config.projectsDir, name, 'tdd', 'log.jsonl'));
  }

  /** Returns a loaded project, opening it (and starting its live servers in the background) if needed. */
  get(name: string): Project {
    if (!NAME_RE.test(name)) throw Object.assign(new Error('invalid project name'), { statusCode: 400 });
    let p = this.map.get(name);
    if (p) return p;
    if (!this.exists(name)) throw Object.assign(new Error(`no project named ${name}`), { statusCode: 404 });
    p = new Project(name);
    this.map.set(name, p);
    const proj = p;
    if (proj.needsStack()) {
      // nothing to install or start until you approve a stack
      orchestratorFor(proj);
      return proj;
    }
    refreshPath();
    if (missingTools(proj.stack).length) {
      // approved, but a required program is not on PATH (the host stopped mid-install, or it was removed):
      // finish the stack the way approval does, with the install and a Retry
      orchestratorFor(proj, { finishStack: true });
      return proj;
    }
    proj.ready = proj.installed() ? Promise.resolve() : proj.install();
    proj.setPhase('starting', 'Starting the prototype');
    proj.started = proj.startLive()
      .then(() => proj.setPhase('idle'))
      .catch(err => proj.fail(`Could not start the prototype: ${err instanceof Error ? err.message : String(err)}`));
    orchestratorFor(proj);
    return proj;
  }

  /**
   * A new project. By default the builder proposes its stack from your first message (the UI always does this);
   * a preset id is still accepted for scripts and the web smoke test.
   */
  async create(name: string, stackId: string = AUTO_STACK): Promise<Project> {
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error(NAME_RULE), { statusCode: 400 });
    }
    const dir = path.join(config.projectsDir, name);
    if (fs.existsSync(dir)) throw Object.assign(new Error(`${name} already exists`), { statusCode: 409 });
    if (stackId !== AUTO_STACK && !presetIds().includes(stackId)) {
      throw Object.assign(new Error(`no stack preset named ${stackId}`), { statusCode: 400 });
    }

    if (stackId === AUTO_STACK) return this.createAuto(name, dir);
    const preset = loadPreset(stackId);
    const template = templateFor(preset);
    if (!template) throw new Error(`The ${stackId} preset has no template`);
    fs.cpSync(template, dir, { recursive: true });
    fs.renameSync(path.join(dir, 'gitignore.txt'), path.join(dir, '.gitignore'));
    if (stackId !== DEFAULT_PRESET) fs.writeFileSync(path.join(dir, 'stack.json'), JSON.stringify(preset, null, 2) + '\n');
    const p = new Project(name);
    this.map.set(name, p);
    await p.git.init();
    p.append({ type: 'project_created', name, template: 'prototype' });
    await p.git.commitAll('iter-0: project template', { withStack: true });
    p.setPhase('starting', 'Installing dependencies');
    this.broadcastList();

    p.ready = p.install().then(async () => { await p.git.commitAll('iter-0: install dependencies'); });
    p.started = p.ready
      .then(() => { p.setPhase('starting', 'Starting the prototype'); return p.startLive(); })
      .then(() => p.setPhase('idle'))
      .catch(err => p.fail(err instanceof Error ? err.message : String(err)));
    orchestratorFor(p);
    return p;
  }

  /** What an import from `raw` would do, without doing it (the dialog shows it as you type). */
  checkImport(raw: string): ImportSourceInfo {
    return describeSource(classifySource(raw, this.importForbidden()));
  }

  private importForbidden() {
    return [config.projectsDir, config.hostRoot];
  }

  /**
   * A project from existing code: a repository on the web or on this computer is cloned (with its history; the
   * original is never changed), any other folder is copied. The host adds its own files around the code, and the
   * builder then proposes a stack that fits it, from your first message, for you to approve.
   */
  async importProject(rawName: string, rawSource: string): Promise<Project> {
    const src = classifySource(rawSource, this.importForbidden());
    const name = rawName.trim() || suggestName(src);
    if (!NAME_RE.test(name)) throw Object.assign(new Error(NAME_RULE), { statusCode: 400 });
    const dir = path.join(config.projectsDir, name);
    if (fs.existsSync(dir)) throw Object.assign(new Error(`${name} already exists`), { statusCode: 409 });
    const from = src.kind === 'remote' ? src.url : src.dir;
    const git = new Git(dir);
    try {
      if (src.kind === 'folder') {
        await copyFolder(src.dir, dir);
        await git.init();
      } else {
        await Git.clone(from, dir, config.projectsDir);
        await git.configure();
      }
      adoptHostFiles(dir);
      // anything under the host's own folders that the source tracked is not the project's any more
      await git.untrack(['tdd', '.data', '.tmp']);
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    const p = new Project(name);
    this.map.set(name, p);
    p.append({ type: 'project_created', name, template: AUTO_STACK, importedFrom: from });
    // withStack: an imported stack.json was renamed, and that removal has to reach HEAD (see adoptHostFiles)
    await p.git.commitAll(`iter-0: import from ${from}`, { withStack: true });
    p.setPhase('idle');
    this.broadcastList();
    orchestratorFor(p);
    return p;
  }

  /** An empty project; the builder proposes its stack from your first message. */
  private async createAuto(name: string, dir: string): Promise<Project> {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), AUTO_CLAUDE_MD);
    fs.writeFileSync(path.join(dir, '.gitignore'), BASE_IGNORE.join('\n') + '\n');
    const p = new Project(name);
    this.map.set(name, p);
    await p.git.init();
    p.append({ type: 'project_created', name, template: AUTO_STACK });
    await p.git.commitAll('iter-0: empty project');
    p.setPhase('idle');
    this.broadcastList();
    orchestratorFor(p);
    return p;
  }

  /**
   * Deletes a project by moving its folder to `.projects/.deleted/<name>-<time>`, so it can be moved back.
   * Refused while the project is in the middle of a step. Returns where the folder went.
   */
  async remove(name: string): Promise<string> {
    if (!NAME_RE.test(name)) throw Object.assign(new Error('invalid project name'), { statusCode: 400 });
    const dir = path.join(config.projectsDir, name);
    if (!fs.existsSync(dir)) throw Object.assign(new Error(`no project named ${name}`), { statusCode: 404 });
    const p = this.map.get(name);
    if (busyProjectNames().includes(name)) {
      throw Object.assign(new Error(`${name} is in the middle of a step; wait for it to finish`), { statusCode: 409 });
    }
    if (p) {
      await Promise.allSettled([p.ready, p.started]);
      await p.stopLive();
      forgetOrchestrator(name);
      this.map.delete(name);
    }
    const trash = path.join(config.projectsDir, '.deleted');
    fs.mkdirSync(trash, { recursive: true });
    const to = path.join(trash, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    // Windows can hold a file open for a moment after its process exits
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(dir, to); break; } catch (err) {
        if (attempt >= 9) throw err;
        await new Promise(r => setTimeout(r, 300));
      }
    }
    this.broadcastList();
    return to;
  }

  async stopAll() {
    await Promise.all(this.loaded().map(p => p.stopLive()));
  }
}

export const projects = new ProjectRegistry();
