import { spawn, type SpawnOptions } from 'node:child_process';
import treeKill from 'tree-kill';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs a process to completion, capturing output. Never uses a shell. */
export function exec(
  cmd: string,
  args: string[],
  opts: SpawnOptions & { timeoutMs?: number; input?: string; onLine?: (line: string, stream: 'out' | 'err') => void } = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let outBuf = '';
    let errBuf = '';
    const emitLines = (buf: string, stream: 'out' | 'err') => {
      const parts = buf.split(/\r?\n/);
      const rest = parts.pop() ?? '';
      if (opts.onLine) for (const p of parts) opts.onLine(p, stream);
      return rest;
    };
    const timer = opts.timeoutMs
      ? setTimeout(() => { timedOut = true; killTree(child.pid); }, opts.timeoutMs)
      : undefined;
    child.stdout!.on('data', (d: Buffer) => { const s = d.toString(); stdout += s; outBuf = emitLines(outBuf + s, 'out'); });
    child.stderr!.on('data', (d: Buffer) => { const s = d.toString(); stderr += s; errBuf = emitLines(errBuf + s, 'err'); });
    child.on('error', (err) => { stderr += String(err); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (opts.onLine) {
        if (outBuf) opts.onLine(outBuf, 'out');
        if (errBuf) opts.onLine(errBuf, 'err');
      }
      resolve({ code, stdout, stderr, timedOut });
    });
    child.stdin!.end(opts.input ?? '');
  });
}

export function killTree(pid: number | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    treeKill(pid, 'SIGKILL', () => resolve());
  });
}
