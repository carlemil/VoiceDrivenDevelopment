import { spawnSync } from 'node:child_process';

/** Runs the program with these command-line words; returns what it printed and its exit code. */
export function run(...args) {
  const r = spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8' });
  return { out: r.stdout, err: r.stderr, code: r.status };
}
