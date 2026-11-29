#!/usr/bin/env node
// PreToolUse guard for the VoiceDrivenDevelopment builder.
// Zero dependencies. Reads the hook payload on stdin, decides, prints a deny
// decision (or nothing), appends every decision to <root>/tdd/hook.log.
//
// Usage (as a hook command):
//   node tdd-guard.mjs --mode build|test-author|test-repair --root <projectDir> [--policy <base64 json>]
//   node tdd-guard.mjs --read-only --root <projectDir>
//   node tdd-guard.mjs --deny-all --root <projectDir>
// The policy comes from the host (the project's stack manifest), never from a file the builder can write.
// Without --policy the default web preset's policy applies.

import fs from 'node:fs';
import path from 'node:path';
import { READ_DENY, defaultPolicyFor, matchAny, mayWrite } from './rules.mjs';

const args = process.argv.slice(2);
function flag(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const mode = args.includes('--read-only') ? 'read-only'
  : args.includes('--deny-all') ? 'deny-all'
  : (flag('--mode') ?? 'build');
const rootArg = flag('--root');
let policy = defaultPolicyFor();
if (flag('--policy')) {
  try { policy = JSON.parse(Buffer.from(flag('--policy'), 'base64').toString('utf8')); } catch { policy = undefined; }
}

function norm(p) {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

// Resolve a path, following junctions/symlinks of the deepest existing ancestor.
function realResolve(base, p) {
  const abs = path.resolve(base, p);
  let probe = abs;
  const tail = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tail.unshift(path.basename(probe));
    probe = parent;
  }
  let real = probe;
  try { real = fs.realpathSync.native(probe); } catch { /* keep probe */ }
  return norm(path.join(real, ...tail));
}

function readStdin() {
  try { return fs.readFileSync(0, 'utf8'); } catch { return ''; }
}

function log(root, line) {
  if (!root) return;
  try {
    const dir = path.join(root, 'tdd');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'hook.log'), line + '\n');
  } catch { /* logging must never break the hook */ }
}

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `TDD guard (${mode}): ${reason}`,
    },
  }));
  process.exit(0);
}

const raw = readStdin();
let input = {};
try { input = JSON.parse(raw); } catch { /* handled below */ }
const toolName = input.tool_name ?? '?';
const toolInput = input.tool_input ?? {};
const stamp = new Date().toISOString();

const root = rootArg ? realResolve(process.cwd(), rootArg) : undefined;
if (!root) deny('no --root configured');
if (!policy || !policy.allow || !Array.isArray(policy.never)) deny('the write policy could not be read');

if (mode === 'deny-all') {
  log(root, `${stamp} DENY ${toolName} (deny-all) ${JSON.stringify(toolInput).slice(0, 300)}`);
  deny(`tool ${toolName} is not available in this run; the host runs commands for you`);
}

const target = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.path;
if (target === undefined) {
  if (mode === 'read-only') {
    // Glob/Grep without a path search the cwd; allow when cwd is inside root.
    const cwd = realResolve(process.cwd(), input.cwd ?? process.cwd());
    if (cwd === root || cwd.startsWith(root + '/')) {
      log(root, `${stamp} ALLOW ${toolName} (no path, cwd inside root)`);
      process.exit(0);
    }
    log(root, `${stamp} DENY ${toolName} (no path, cwd outside root) ${JSON.stringify(input).slice(0, 2000)}`);
    deny('search outside the project folder is not allowed');
  }
  log(root, `${stamp} DENY ${toolName} (unknown path field) STDIN=${raw.slice(0, 4000)}`);
  deny('could not determine the target path of this tool call');
}

const abs = realResolve(input.cwd ?? root, String(target));
const inside = abs === root || abs.startsWith(root + '/');
if (!inside) {
  log(root, `${stamp} DENY ${toolName} outside root: ${abs}`);
  deny(`${target} is outside the project folder`);
}
const rel = abs === root ? '' : abs.slice(root.length + 1);

if (mode === 'read-only') {
  if (matchAny(rel, READ_DENY)) {
    log(root, `${stamp} DENY ${toolName} read ${rel}`);
    deny(`may not read ${rel}`);
  }
  log(root, `${stamp} ALLOW ${toolName} read ${rel}`);
  process.exit(0);
}

const decision = mayWrite(mode, rel, policy);
if (!decision.ok) {
  log(root, `${stamp} DENY ${toolName} ${rel}`);
  deny(decision.reason);
}
log(root, `${stamp} ALLOW ${toolName} ${rel}`);
process.exit(0);
