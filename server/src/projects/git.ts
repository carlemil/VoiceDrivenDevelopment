import { exec } from '../util/proc.ts';

export class Git {
  constructor(private readonly cwd: string) {}

  private async run(args: string[], allowFail = false) {
    const r = await exec('git', args, { cwd: this.cwd, timeoutMs: 60_000 });
    if (r.code !== 0 && !allowFail) {
      throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
    }
    return r;
  }

  async init() {
    await this.run(['init', '-b', 'main']);
    await this.configure();
  }

  /** The host's commit identity and line endings, for a new repository or a clone. */
  async configure() {
    await this.run(['config', 'user.name', 'VoiceDrivenDevelopment']);
    await this.run(['config', 'user.email', 'tdd@localhost']);
    await this.run(['config', 'core.autocrlf', 'false']);
  }

  /**
   * Clones `source` (an https/ssh address or a local repository's folder) into `dir`. Submodules are left out,
   * nothing is ever pushed back, and git never waits for a password prompt (private repositories need a stored
   * credential). The ext:: transport, which runs a command, is off.
   */
  static async clone(source: string, dir: string, cwd: string) {
    const r = await exec('git', [
      '-c', 'protocol.ext.allow=never', 'clone', '--no-recurse-submodules', '--no-hardlinks', '--config', 'core.autocrlf=false', '--', source, dir,
    ], { cwd, timeoutMs: 15 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    if (r.code !== 0 || r.timedOut) {
      const why = r.timedOut ? 'it took longer than 15 minutes' : (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
      throw Object.assign(new Error(`Could not clone ${source}: ${why}`), { statusCode: 400 });
    }
  }

  /**
   * Stages everything and commits. Returns the new commit hash, or undefined if nothing changed.
   * stack.json is left out unless `withStack` is set (only where the host has just written it itself),
   * so a change to it in the working tree never reaches HEAD, which is where the host reads it from.
   */
  async commitAll(message: string, { withStack = false } = {}): Promise<string | undefined> {
    await this.run(['add', '-A']);
    if (!withStack) {
      // back to what HEAD has (or untracked when HEAD has none); before the first commit there is no HEAD
      const reset = await this.run(['reset', '-q', '--', 'stack.json'], true);
      if (reset.code !== 0) await this.run(['rm', '--cached', '-q', '--ignore-unmatch', '--', 'stack.json'], true);
    }
    const staged = await this.run(['diff', '--cached', '--quiet'], true);
    if (staged.code === 0) return undefined;
    await this.run(['commit', '-q', '-m', message]);
    return this.head();
  }

  async head(): Promise<string | undefined> {
    const r = await this.run(['rev-parse', '--short', 'HEAD'], true);
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  /** Paths changed relative to HEAD (tracked and untracked, respecting .gitignore). */
  async changedPaths(): Promise<string[]> {
    const r = await this.run(['status', '--porcelain', '-uall', '-z']);
    const out: string[] = [];
    const parts = r.stdout.split('\0').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const code = entry.slice(0, 2);
      out.push(entry.slice(3));
      if (code.startsWith('R') || code.startsWith('C')) i++; // skip rename source
    }
    return out;
  }

  /** Discards changes to the given paths: tracked files are restored, untracked files removed. */
  async revert(paths: string[]) {
    if (!paths.length) return;
    const tracked = await this.run(['ls-files', '-z', '--', ...paths]);
    const trackedSet = new Set(tracked.stdout.split('\0').filter(Boolean));
    const restore = paths.filter(p => trackedSet.has(p));
    const remove = paths.filter(p => !trackedSet.has(p));
    if (restore.length) await this.run(['checkout', 'HEAD', '--', ...restore]);
    if (remove.length) await this.run(['clean', '-f', '-q', '--', ...remove]);
  }

  async diff(paths: string[] = []): Promise<string> {
    await this.run(['add', '-A', '--', ...(paths.length ? paths : ['.'])]);
    const r = await this.run(['diff', '--cached', '--', ...paths]);
    await this.run(['reset', '-q', '--', ...(paths.length ? paths : ['.'])], true);
    return r.stdout;
  }

  async lsFiles(): Promise<string[]> {
    const r = await this.run(['ls-files']);
    return r.stdout.split(/\r?\n/).filter(Boolean);
  }

  /** Stops tracking these paths (files or folders) and leaves the files where they are. */
  async untrack(paths: string[]) {
    if (paths.length) await this.run(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...paths], true);
  }

  async rm(paths: string[]) {
    if (paths.length) await this.run(['rm', '-q', '-f', '--', ...paths], true);
  }
}
