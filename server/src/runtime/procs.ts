import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { killTree } from '../util/proc.ts';
import { waitForPort } from './ports.ts';

export interface InstanceOptions {
  projectDir: string;
  kind: 'live' | 'test';
  web: number;
  api: number;
  /** Respawn the API whenever it exits on its own (test instance: /__tdd/exit restarts it). */
  respawnApi?: boolean;
  /** Let the web server listen on every network interface, not only 127.0.0.1. The API stays local; Vite forwards /api to it. */
  lan?: boolean;
  onLine?: (proc: 'web' | 'api', line: string) => void;
  startTimeoutMs?: number;
}

/** One running copy of a prototype: a Vite dev server and an Express API. */
export class PrototypeInstance {
  private apiProc?: ChildProcess;
  private webProc?: ChildProcess;
  private stopping = false;
  private readonly tail: string[] = [];
  private respawning?: Promise<void>;
  /** pid reported by /__tdd/health (tsx runs the server in a child of the spawned process). */
  private healthPid?: number;

  constructor(readonly opts: InstanceOptions) {}

  get dataDir() {
    return path.join(this.opts.projectDir, this.opts.kind === 'live' ? '.data/live' : '.tmp/test-data');
  }

  get apiPid() {
    return this.healthPid;
  }

  /** Last lines of server output, for error messages. */
  recentOutput(n = 40) {
    return this.tail.slice(-n).join('\n');
  }

  private bin(rel: string) {
    const p = path.join(this.opts.projectDir, 'node_modules', rel);
    if (!fs.existsSync(p)) throw new Error(`${rel} is missing; npm install has not finished in ${this.opts.projectDir}`);
    return p;
  }

  private pipe(proc: 'web' | 'api', child: ChildProcess) {
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString();
      const parts = buf.split(/\r?\n/);
      buf = parts.pop() ?? '';
      for (const line of parts) {
        if (!line.startsWith('@@API ')) {
          this.tail.push(`[${proc}] ${line}`);
          if (this.tail.length > 200) this.tail.shift();
        }
        this.opts.onLine?.(proc, line);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
  }

  private env(extra: Record<string, string>) {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra, FORCE_COLOR: '0', NO_COLOR: '1' };
    // never leak host-only settings into the prototype
    for (const k of Object.keys(env)) if (k.startsWith('TDD_') && !(k in extra)) delete env[k];
    return env;
  }

  async startApi() {
    this.stopping = false;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const child = spawn(process.execPath, [this.bin('tsx/dist/cli.mjs'), 'app/api/src/server.ts'], {
      cwd: this.opts.projectDir,
      env: this.env({
        PORT: String(this.opts.api),
        DATA_DIR: this.dataDir,
        ...(this.opts.kind === 'test' ? { TDD_DEV: '1' } : {}),
      }),
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.apiProc = child;
    this.pipe('api', child);
    child.on('exit', (code) => {
      if (this.apiProc !== child) return;
      this.apiProc = undefined;
      this.tail.push(`[api] exited with code ${code}`);
      if (!this.stopping && this.opts.respawnApi) {
        this.respawning = this.startApi().catch(() => {}).finally(() => { this.respawning = undefined; });
      }
    });
    await this.waitHealthy(child);
  }

  private async waitHealthy(child: ChildProcess) {
    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 60_000);
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`API exited during start:\n${this.recentOutput()}`);
      try {
        const r = await fetch(`http://127.0.0.1:${this.opts.api}/__tdd/health`);
        if (r.ok) {
          const body = (await r.json()) as { pid?: number };
          if (body.pid && body.pid !== this.healthPid) { this.healthPid = body.pid; return; }
        }
      } catch { /* not up yet */ }
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`API did not become healthy on port ${this.opts.api}:\n${this.recentOutput()}`);
  }

  async startWeb() {
    this.stopping = false;
    const child = spawn(process.execPath, [this.bin('vite/bin/vite.js'), '--config', 'app/web/vite.config.ts', '--clearScreen', 'false',
      // the live and the test instance are two dev servers for the same folder; Vite 8 locks against that by default
      '--bypass-lock',
      // overrides server.host in the project's (host-owned) vite.config.ts
      ...(this.opts.lan ? ['--host', '0.0.0.0'] : [])], {
      cwd: this.opts.projectDir,
      env: this.env({ TDD_WEB_PORT: String(this.opts.web), TDD_API_PORT: String(this.opts.api) }),
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.webProc = child;
    this.pipe('web', child);
    child.on('exit', (code) => {
      if (this.webProc === child) this.webProc = undefined;
      this.tail.push(`[web] exited with code ${code}`);
    });
    const up = await waitForPort(this.opts.web, this.opts.startTimeoutMs ?? 60_000);
    if (!up || child.exitCode !== null) throw new Error(`Vite did not start on port ${this.opts.web}:\n${this.recentOutput()}`);
  }

  async start() {
    await this.startApi();
    await this.startWeb();
  }

  async restartApi() {
    const old = this.apiProc;
    const wasRespawn = this.opts.respawnApi;
    this.opts.respawnApi = false;
    this.apiProc = undefined;
    await killTree(old?.pid);
    this.opts.respawnApi = wasRespawn;
    await this.startApi();
  }

  /** Waits for an in-flight automatic respawn (used after a test run). */
  async settle() {
    await this.respawning;
  }

  async stop() {
    this.stopping = true;
    const pids = [this.apiProc?.pid, this.webProc?.pid];
    this.apiProc = undefined;
    this.webProc = undefined;
    await Promise.all(pids.map(killTree));
  }

  get running() {
    return Boolean(this.apiProc && this.webProc);
  }
}
