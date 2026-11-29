import fs from 'node:fs';
import path from 'node:path';
import { testPortKey, type Actor, type EventBody, type LogEvent, type Phase, type ProgressLine, type ProjectState, type ProjectSummary, type StackManifest } from '@tdd/shared';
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
import { orchestratorFor } from '../pipeline/orchestrator.ts';
import { DEFAULT_PRESET, loadPreset, loadStack, prepare, templateFor } from '../stack/manifest.ts';

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Install commands that run once per host process (e.g. a browser download), by their label. */
const onceDone = new Set<string>();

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
    };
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
    this.stackCache ??= loadStack(this.dir);
    return this.stackCache;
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
    this.live = new StackInstance({
      projectDir: this.dir,
      kind: 'live',
      stack: this.stack,
      ports: ports.live,
      startTimeoutMs: config.timeouts.serverStartMs,
      onLine: (proc, line) => {
        const prefix = this.stack.processes.find(d => d.id === proc)?.apiLogPrefix;
        const entry = prefix ? parseApiLine(line, prefix) : undefined;
        if (entry) {
          this.apiLog.add(entry);
          hub.broadcast({ kind: 'api_log', project: this.name, entry });
        }
      },
    });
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
    proj.ready = proj.installed() ? Promise.resolve() : proj.install();
    proj.setPhase('starting', 'Starting the prototype');
    proj.started = proj.startLive()
      .then(() => proj.setPhase('idle'))
      .catch(err => proj.fail(`Could not start the prototype: ${err instanceof Error ? err.message : String(err)}`));
    orchestratorFor(proj);
    return proj;
  }

  async create(name: string): Promise<Project> {
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error('Project names use lowercase letters, digits and dashes, max 40 characters.'), { statusCode: 400 });
    }
    const dir = path.join(config.projectsDir, name);
    if (fs.existsSync(dir)) throw Object.assign(new Error(`${name} already exists`), { statusCode: 409 });

    const preset = loadPreset(DEFAULT_PRESET);
    const template = templateFor(preset);
    if (!template) throw new Error(`The ${DEFAULT_PRESET} preset has no template`);
    fs.cpSync(template, dir, { recursive: true });
    fs.renameSync(path.join(dir, 'gitignore.txt'), path.join(dir, '.gitignore'));
    const p = new Project(name);
    this.map.set(name, p);
    await p.git.init();
    p.append({ type: 'project_created', name, template: 'prototype' });
    await p.git.commitAll('iter-0: project template');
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

  async stopAll() {
    await Promise.all(this.loaded().map(p => p.stopLive()));
  }
}

export const projects = new ProjectRegistry();
