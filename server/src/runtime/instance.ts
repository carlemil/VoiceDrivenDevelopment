import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { restartableProcess, type StackManifest, type StackProcess } from '@tdd/shared';
import { killTree } from '../util/proc.ts';
import { waitForPort } from './ports.ts';
import { fill, prepare, type Vars } from '../stack/manifest.ts';

export interface InstanceOptions {
  projectDir: string;
  kind: 'live' | 'test';
  stack: StackManifest;
  ports: Record<string, number>;
  onLine?: (proc: string, line: string) => void;
  startTimeoutMs?: number;
  /** Let processes open visible windows (a live instance whose preview is "window"). */
  showWindows?: boolean;
  /** A process exited without the host stopping it (e.g. you closed its window). */
  onExit?: (proc: string, code: number | null) => void;
}

interface Running { def: StackProcess; child: ChildProcess; pid?: number }

/** One running copy of a project: the processes its stack.json lists, started in order. */
export class StackInstance {
  private readonly procs = new Map<string, Running>();
  private readonly lastPid = new Map<string, number>();
  private stopping = false;
  private readonly tail: string[] = [];
  private respawning?: Promise<void>;
  private noRespawn = new Set<string>();

  constructor(readonly opts: InstanceOptions) {}

  get ports() { return this.opts.ports; }

  get dataDir() {
    return path.join(this.opts.projectDir, this.opts.kind === 'live' ? '.data/live' : '.tmp/test-data');
  }

  private get vars(): Vars {
    return { ports: this.opts.ports, dataDir: this.dataDir, instance: this.opts.kind };
  }

  /** Last lines of program output, for error messages. */
  recentOutput(n = 40) {
    return this.tail.slice(-n).join('\n');
  }

  /** Process id a process reported about itself (ready.pidField), else the spawned one. */
  pidOf(id: string) {
    return this.lastPid.get(id) ?? this.procs.get(id)?.child.pid;
  }

  /** The process the "Restart" button restarts. */
  get restartable(): StackProcess | undefined {
    return restartableProcess(this.opts.stack.processes)?.def;
  }

  private pipe(def: StackProcess, child: ChildProcess) {
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString();
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? '';
      for (const line of parts) {
        if (!(def.apiLogPrefix && line.startsWith(def.apiLogPrefix))) {
          this.tail.push(`[${def.id}] ${line}`);
          if (this.tail.length > 200) this.tail.shift();
        }
        this.opts.onLine?.(def.id, line);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
  }

  private async startOne(def: StackProcess) {
    this.stopping = false;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const c = prepare(def, this.opts.projectDir, this.vars);
    const child = spawn(c.file, c.args, {
      cwd: c.cwd, env: c.env, windowsHide: !this.opts.showWindows, shell: false, windowsVerbatimArguments: c.verbatim,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const running: Running = { def, child };
    this.procs.set(def.id, running);
    const lines: string[] = [];
    const lineWaiters: ((l: string) => void)[] = [];
    this.pipe(def, child);
    const onData = (d: Buffer) => { for (const l of d.toString().split(/\r?\n/)) { lines.push(l); lineWaiters.forEach(w => w(l)); } };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err) => this.tail.push(`[${def.id}] ${String(err)}`));
    child.on('exit', (code) => {
      if (this.procs.get(def.id)?.child !== child) return;
      this.procs.delete(def.id);
      this.tail.push(`[${def.id}] exited with code ${code}`);
      if (!this.stopping) this.opts.onExit?.(def.id, code);
      if (!this.stopping && this.opts.kind === 'test' && def.respawnInTest && !this.noRespawn.has(def.id)) {
        this.respawning = this.startOne(def).catch(() => {}).finally(() => { this.respawning = undefined; });
      }
    });
    await this.waitReady(def, child, lines, lineWaiters);
  }

  private async waitReady(def: StackProcess, child: ChildProcess, lines: string[], waiters: ((l: string) => void)[]) {
    const timeout = this.opts.startTimeoutMs ?? 60_000;
    const deadline = Date.now() + timeout;
    const failed = (why: string) => new Error(`${def.id} ${why}:\n${this.recentOutput()}`);
    const r = def.ready;
    if (!r) return;
    if ('delayMs' in r) {
      await new Promise(res => setTimeout(res, r.delayMs));
      // a one-shot program (a CLI run) may finish before the delay; only a failing exit is an error
      if (child.exitCode !== null && child.exitCode !== 0) throw failed('exited during start');
      return;
    }
    if ('port' in r) {
      const port = this.opts.ports[r.port];
      const up = await waitForPort(port, timeout);
      if (!up || child.exitCode !== null) throw failed(`did not start on port ${port}`);
      return;
    }
    if ('logLine' in r) {
      const re = new RegExp(r.logLine);
      if (lines.some(l => re.test(l))) return;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(failed(`did not print ${r.logLine} within ${timeout / 1000}s`)), timeout);
        child.once('exit', () => { clearTimeout(t); reject(failed('exited during start')); });
        waiters.push(l => { if (re.test(l)) { clearTimeout(t); resolve(); } });
      });
      return;
    }
    const url = fill(r.http, this.vars);
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw failed('exited during start');
      try {
        const res = await fetch(url);
        if (res.ok) {
          if (!r.pidField) return;
          const body = (await res.json()) as Record<string, unknown>;
          const pid = Number(body[r.pidField]);
          if (pid && pid !== this.lastPid.get(def.id)) { this.lastPid.set(def.id, pid); return; }
        }
      } catch { /* not up yet */ }
      await new Promise(res => setTimeout(res, 200));
    }
    throw failed(`did not become ready at ${url}`);
  }

  async start() {
    for (const def of this.opts.stack.processes) await this.startOne(def);
  }

  /** Restarts one process (default: the one with a restart button). */
  async restart(id = this.restartable?.id) {
    const def = this.opts.stack.processes.find(p => p.id === id);
    if (!def) throw new Error(`no process ${id} to restart`);
    const old = this.procs.get(def.id);
    this.noRespawn.add(def.id);
    this.procs.delete(def.id);
    await killTree(old?.child.pid);
    this.noRespawn.delete(def.id);
    await this.startOne(def);
  }

  /** Waits for an in-flight automatic respawn (used after a test run). */
  async settle() {
    await this.respawning;
  }

  async stop() {
    this.stopping = true;
    const pids = [...this.procs.values()].map(r => r.child.pid);
    this.procs.clear();
    await Promise.all(pids.map(killTree));
  }

  get running() {
    return this.opts.stack.processes.every(p => this.procs.has(p.id));
  }
}
