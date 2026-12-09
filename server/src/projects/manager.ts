import fs from 'node:fs';
import path from 'node:path';
import type { Actor, EventBody, LogEvent, Phase, ProgressLine, ProjectState, ProjectSummary } from '@tdd/shared';
import { config } from '../config.ts';
import { hub } from '../ws.ts';
import { exec } from '../util/proc.ts';
import { EventLog } from './log.ts';
import { SessionStore } from './session.ts';
import { Git } from './git.ts';
import { reduce } from './state.ts';
import { renderDecisions } from './decisions.ts';
import { ApiLogStore, parseApiLine } from '../runtime/apiLog.ts';
import { PrototypeInstance } from '../runtime/procs.ts';
import { allocatePorts } from '../runtime/ports.ts';
import { busyProjectNames, forgetOrchestrator, orchestratorFor } from '../pipeline/orchestrator.ts';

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

function npmCli(): string {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter((p): p is string => Boolean(p && p.endsWith('.js')));
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error('Cannot find npm-cli.js next to node.exe');
  return found;
}

let chromiumInstalled = false;

/** One project under .projects/<name>. Owns its log, git repo and live prototype instance. */
export class Project {
  readonly dir: string;
  readonly log: EventLog;
  readonly session: SessionStore;
  readonly git: Git;
  readonly apiLog: ApiLogStore;
  live?: PrototypeInstance;
  phase: Phase = 'idle';
  phaseDetail?: string;
  phaseSince = new Date().toISOString();
  lastActivity?: ProgressLine;
  lastError?: string;
  failedPhase?: Phase;
  /** Log seq the running build has already taken in (utterances after it are still queued). */
  buildCutoff = 0;
  /** Resolves when npm install has finished. */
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

  async npmInstall(runId = 'setup'): Promise<void> {
    this.progress(runId, 'info', 'npm install …');
    const r = await exec(process.execPath, [npmCli(), 'install', '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: this.dir,
      timeoutMs: 10 * 60_000,
      onLine: (line) => { if (line.trim()) this.progress(runId, 'info', line); },
    });
    if (r.code !== 0) throw new Error(`npm install failed (${r.code}):\n${(r.stderr || r.stdout).slice(-4000)}`);
    if (!chromiumInstalled) {
      this.progress(runId, 'info', 'Installing the Playwright Chromium browser (first project only) …');
      const pw = await exec(process.execPath, [path.join(this.dir, 'node_modules', '@playwright', 'test', 'cli.js'), 'install', 'chromium'], {
        cwd: this.dir,
        timeoutMs: 10 * 60_000,
      });
      if (pw.code !== 0) throw new Error(`playwright install chromium failed:\n${(pw.stderr || pw.stdout).slice(-4000)}`);
      chromiumInstalled = true;
    }
    this.progress(runId, 'info', 'Dependencies installed.');
  }

  // ---------- live prototype ----------

  async ensurePorts() {
    const claimed = new Set<number>([config.apiPort, config.uiPort]);
    for (const p of projects.loaded()) {
      if (p === this || !p.session.data.ports) continue;
      Object.values(p.session.data.ports).forEach(n => claimed.add(n));
    }
    const ports = await allocatePorts(config.portBase, config.portSpan, claimed, this.session.data.ports);
    this.session.update({ ports });
    return ports;
  }

  async startLive() {
    await this.ready;
    const ports = await this.ensurePorts();
    await this.live?.stop();
    this.live = new PrototypeInstance({
      projectDir: this.dir,
      kind: 'live',
      lan: config.lan,
      web: ports.web,
      api: ports.api,
      startTimeoutMs: config.timeouts.serverStartMs,
      onLine: (proc, line) => {
        const entry = proc === 'api' ? parseApiLine(line) : undefined;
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
    this.append({ type: 'servers', live: { web: ports.web, api: ports.api }, test: { web: ports.testWeb, api: ports.testApi }, action: 'start' });
    hub.broadcast({ kind: 'reload', project: this.name });
  }

  async restartLiveApi() {
    if (!this.live) return this.startLive();
    await this.live.restartApi();
    const ports = this.session.data.ports!;
    this.append({ type: 'servers', live: { web: ports.web, api: ports.api }, test: { web: ports.testWeb, api: ports.testApi }, action: 'restart_api' });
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
    proj.ready = fs.existsSync(path.join(proj.dir, 'node_modules')) ? Promise.resolve() : proj.npmInstall();
    proj.setPhase('starting', 'Starting the prototype');
    proj.started = proj.startLive()
      .then(() => proj.setPhase('idle'))
      .catch(err => proj.fail(`Could not start the prototype: ${err instanceof Error ? err.message : String(err)}`));
    orchestratorFor(proj);
    return proj;
  }

  async create(name: string): Promise<Project> {
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error(NAME_RULE), { statusCode: 400 });
    }
    const dir = path.join(config.projectsDir, name);
    if (fs.existsSync(dir)) throw Object.assign(new Error(`${name} already exists`), { statusCode: 409 });

    fs.cpSync(config.templateDir, dir, { recursive: true });
    fs.renameSync(path.join(dir, 'gitignore.txt'), path.join(dir, '.gitignore'));
    const p = new Project(name);
    this.map.set(name, p);
    await p.git.init();
    p.append({ type: 'project_created', name, template: 'prototype' });
    await p.git.commitAll('iter-0: project template');
    p.setPhase('starting', 'Installing dependencies');
    this.broadcastList();

    p.ready = p.npmInstall().then(async () => { await p.git.commitAll('iter-0: install dependencies'); });
    p.started = p.ready
      .then(() => { p.setPhase('starting', 'Starting the prototype'); return p.startLive(); })
      .then(() => p.setPhase('idle'))
      .catch(err => p.fail(err instanceof Error ? err.message : String(err)));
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
