import { spawnSync } from 'node:child_process';
export function run(...args) {
  const r = spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8' });
  return { out: r.stdout, code: r.status };
}
