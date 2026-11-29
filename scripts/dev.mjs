#!/usr/bin/env node
// Starts the host API (127.0.0.1:4800) and the host UI (127.0.0.1:4801). Ctrl+C stops both and every prototype.
// Environment overrides: TDD_HOST_PORT, TDD_UI_PORT, TDD_PORT_BASE, TDD_PROJECTS_DIR, TDD_FAKE_BUILDER=1, TDD_MODEL, TDD_MAX_BUDGET_USD.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const tsxCli = path.join(path.dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');

const uiPort = process.env.TDD_UI_PORT ?? '4801';
const env = { ...process.env, FORCE_COLOR: '1' };

const children = [
  spawn(process.execPath, [tsxCli, path.join('server', 'src', 'index.ts')], { cwd: root, env, stdio: 'inherit' }),
  spawn(process.execPath, [viteBin, '--config', path.join('web', 'vite.config.ts'), '--clearScreen', 'false', '--logLevel', 'warn', '--bypass-lock'], { cwd: root, env, stdio: 'inherit' }),
];

console.log(`\n  TalkDrivenDevelopment  →  http://127.0.0.1:${uiPort}\n`);

let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGINT');
  setTimeout(() => process.exit(code), 3000).unref();
};
for (const c of children) c.on('exit', (code) => { if (!stopping) { console.error(`a host process exited (${code}); stopping`); stop(code ?? 1); } });
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
