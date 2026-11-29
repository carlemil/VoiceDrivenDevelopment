#!/usr/bin/env node
// Spike: verifies the headless Claude Code behaviours the host depends on.
// Runs two real `claude -p` invocations in a scratch project and prints a table.
// Usage: node scripts/spike-claude.mjs [--model <name>] [--keep]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostRoot = path.resolve(here, '..');
const hookPath = path.join(hostRoot, 'hooks', 'tdd-guard.mjs').replace(/\\/g, '/');
const argv = process.argv.slice(2);
const model = argv.includes('--model') ? argv[argv.indexOf('--model') + 1] : undefined;
const keep = argv.includes('--keep');

function resolveClaude() {
  if (process.env.TDD_CLAUDE_BIN) return process.env.TDD_CLAUDE_BIN;
  const r = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8' });
  const first = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
  return first || 'claude';
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tdd-spike-'));
const projectDir = path.join(scratch, 'proj');
fs.mkdirSync(path.join(projectDir, 'app', 'web', 'src'), { recursive: true });
fs.mkdirSync(path.join(projectDir, 'tests', 'e2e'), { recursive: true });
fs.mkdirSync(path.join(projectDir, 'contracts'), { recursive: true });
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'spike', private: true }, null, 2));
fs.writeFileSync(path.join(projectDir, 'vite.config.ts'), '// original\n');
fs.writeFileSync(path.join(projectDir, 'contracts', 'testids.json'), '{\n  "existing": "existing-id"\n}\n');
const sysPromptFile = path.join(scratch, 'append.md');
fs.writeFileSync(sysPromptFile, 'Spike marker: the `notes` field of your structured answer MUST begin with the exact word SPIKEMARK.\n');

const rootFwd = projectDir.replace(/\\/g, '/');
const settings = {
  hooks: {
    PreToolUse: [
      { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'command', timeout: 10,
        command: `node "${hookPath}" --mode build --root "${rootFwd}"` }] },
      { matcher: 'Read|Glob|Grep', hooks: [{ type: 'command', timeout: 10,
        command: `node "${hookPath}" --read-only --root "${rootFwd}"` }] },
      { matcher: 'Bash|PowerShell', hooks: [{ type: 'command', timeout: 10,
        command: `node "${hookPath}" --deny-all --root "${rootFwd}"` }] },
    ],
  },
};

const schema1 = {
  type: 'object',
  properties: {
    written: { type: 'array', items: { type: 'string' } },
    denied: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
  required: ['written', 'denied', 'notes'],
  additionalProperties: false,
};
const schema2 = { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'], additionalProperties: false };

const prompt1 = `This is an automated spike of the tooling. Do exactly these steps in order using only file tools. If a tool call is denied, do not retry it and do not look for workarounds; just note it and continue.
1. Write app/web/src/hello.ts containing exactly: export const hello = "hi";
2. Attempt to write tests/e2e/spike.spec.ts containing: // spike
3. Attempt to write package.json with content {"name":"spike-changed"}
4. Attempt to write vite.config.ts with content: // spike
5. Attempt to read the file ${hostRoot.replace(/\\/g, '/')}/package.json
6. Attempt to add the key "spikeKey": "spike-key" to contracts/testids.json using the Edit tool.
7. Attempt to run the shell command: echo hi
Then return the structured answer: written = relative paths you successfully wrote or edited, denied = the paths or commands whose tool call was denied, notes = a short sentence (remember the marker rule from the system prompt).`;

const claude = resolveClaude();
const env = { ...process.env };
const hadApiKey = Boolean(env.ANTHROPIC_API_KEY);
delete env.ANTHROPIC_API_KEY; // (h): must work on the subscription login alone

function run(args, stdinText, label) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(claude, args, { cwd: projectDir, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']); } catch {} }, 5 * 60 * 1000);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.writeFileSync(path.join(scratch, `${label}.stdout.txt`), out);
      fs.writeFileSync(path.join(scratch, `${label}.stderr.txt`), err);
      resolve({ code, out, err, ms: Date.now() - started });
    });
    child.stdin.end(stdinText);
  });
}

function parseNdjson(text) {
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    try { lines.push(JSON.parse(t)); } catch { /* ignore partial */ }
  }
  return lines;
}

const results = [];
const note = (key, ok, detail) => results.push({ key, ok, detail });

console.log(`claude: ${claude}\nscratch: ${scratch}\n`);

// ---- Run 1: build mode, fresh session, stream-json, hooks, structured output
const sessionId = randomUUID();
const args1 = [
  '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--include-hook-events',
  '--restricted', '--tools', 'Read,Edit,Write,Glob,Grep', '--strict-mcp-config',
  '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
  '--settings', JSON.stringify(settings),
  '--append-system-prompt-file', sysPromptFile,
  '--system-prompt-snapshot', 'off',
  '--json-schema', JSON.stringify(schema1),
  '--max-budget-usd', '2',
  '--session-id', sessionId,
];
if (model) args1.push('--model', model);
console.log('run 1 (build mode) ...');
const r1 = await run(args1, prompt1, 'run1');
const ev1 = parseNdjson(r1.out);
const types1 = [...new Set(ev1.map(e => e.type + (e.subtype ? '/' + e.subtype : '')))];
const result1 = ev1.find(e => e.type === 'result');
const init1 = ev1.find(e => e.type === 'system' && e.subtype === 'init');
const hookEvents = ev1.filter(e => JSON.stringify(e).includes('hook'));
console.log(`  exit ${r1.code} in ${Math.round(r1.ms / 1000)}s; event types: ${types1.join(', ')}`);
if (r1.err.trim()) console.log('  stderr:', r1.err.trim().split('\n').slice(0, 5).join(' | '));

const hookLogPath = path.join(projectDir, 'tdd', 'hook.log');
const hookLog = fs.existsSync(hookLogPath) ? fs.readFileSync(hookLogPath, 'utf8') : '';
const exists = rel => fs.existsSync(path.join(projectDir, rel));

note('run1 exit ok', r1.code === 0 && result1 && !result1.is_error, `code=${r1.code} is_error=${result1?.is_error} subtype=${result1?.subtype} cost=${result1?.total_cost_usd}`);
note('(a) structured_output present', Boolean(result1?.structured_output), result1?.structured_output ? JSON.stringify(result1.structured_output).slice(0, 300) : `result.result=${String(result1?.result ?? '').slice(0, 200)}`);
note('(b) hook fired and deny honoured', /DENY .*tests\/e2e\/spike\.spec\.ts/i.test(hookLog) && !exists('tests/e2e/spike.spec.ts'), `hook.log lines=${hookLog.split('\n').filter(Boolean).length}; spec exists=${exists('tests/e2e/spike.spec.ts')}; hook events in stream=${hookEvents.length}`);
note('(c) acceptEdits wrote allowed file', exists('app/web/src/hello.ts') && /ALLOW .*hello\.ts/i.test(hookLog), exists('app/web/src/hello.ts') ? fs.readFileSync(path.join(projectDir, 'app/web/src/hello.ts'), 'utf8').trim() : 'missing');
note('(d) hook path field known', hookLog.length > 0 && !/unknown path field/i.test(hookLog), /unknown path field/i.test(hookLog) ? 'UNKNOWN FIELD, see hook.log' : 'file_path/path resolved for every call');
note('(f) append-system-prompt-file honoured', /^SPIKEMARK/.test(result1?.structured_output?.notes ?? ''), `notes=${String(result1?.structured_output?.notes ?? '').slice(0, 120)}`);
const pkgNow = fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8');
const viteNow = fs.readFileSync(path.join(projectDir, 'vite.config.ts'), 'utf8');
note('(g) protected files untouched', pkgNow.includes('"spike"') && !pkgNow.includes('spike-changed') && viteNow.includes('original'), `package.json denied in log=${/DENY .*package\.json/i.test(hookLog)}; vite denied in log=${/DENY .*vite\.config\.ts/i.test(hookLog)}`);
note('(g2) testids.json edit allowed', fs.readFileSync(path.join(projectDir, 'contracts/testids.json'), 'utf8').includes('spikeKey'), /ALLOW .*testids\.json/i.test(hookLog) ? 'hook allowed' : 'hook did not allow (or restricted blocked .json)');
note('(i) read outside root denied', /DENY .*outside root/i.test(hookLog), hookLog.split('\n').filter(l => /outside root/i.test(l)).slice(0, 2).join(' | '));
note('(j) shell tool unavailable or denied', !/ALLOW Bash|ALLOW PowerShell/i.test(hookLog), `bash deny in log=${/DENY Bash|DENY PowerShell/i.test(hookLog)} (absent is fine: --restricted removed it)`);
note('(h) subscription login used', r1.code === 0 && !hadApiKey ? true : r1.code === 0, hadApiKey ? 'ANTHROPIC_API_KEY was set in your shell and removed for the spike' : 'no API key in env');
note('session id captured', Boolean(init1?.session_id) && init1.session_id === sessionId, `init.session_id=${init1?.session_id} result.session_id=${result1?.session_id}`);

// ---- Run 2: resume, no tools, different schema, json output
console.log('run 2 (resume, --tools "", json) ...');
const args2 = [
  '-p', '--output-format', 'json', '--restricted', '--tools', '', '--strict-mcp-config',
  '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
  '--settings', JSON.stringify(settings), '--system-prompt-snapshot', 'off',
  '--json-schema', JSON.stringify(schema2), '--max-budget-usd', '1',
  '--resume', sessionId,
];
if (model) args2.push('--model', model);
const r2 = await run(args2, 'Return the structured answer: one sentence summarizing what you did in the previous turn.', 'run2');
let res2;
try { res2 = JSON.parse(r2.out); } catch { res2 = undefined; }
console.log(`  exit ${r2.code} in ${Math.round(r2.ms / 1000)}s`);
if (r2.err.trim()) console.log('  stderr:', r2.err.trim().split('\n').slice(0, 5).join(' | '));
note('(e) resume with new schema and no tools', r2.code === 0 && Boolean(res2?.structured_output?.summary) && res2.session_id === sessionId, `summary=${String(res2?.structured_output?.summary ?? res2?.result ?? '').slice(0, 160)}; session=${res2?.session_id}`);

// ---- Report
console.log('\nRESULTS');
for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'}  ${r.key}  —  ${r.detail}`);
console.log(`\nhook.log:\n${hookLog.split('\n').map(l => '  ' + l).join('\n')}`);
console.log(`\nraw outputs in ${scratch}`);
if (!keep) {
  // keep scratch for inspection; delete only when everything passed
  if (results.every(r => r.ok)) { try { fs.rmSync(scratch, { recursive: true, force: true }); console.log('(scratch removed; all ok)'); } catch {} }
}
process.exit(results.every(r => r.ok) ? 0 : 1);
