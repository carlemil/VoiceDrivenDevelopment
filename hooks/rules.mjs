// Single source of truth for which project paths each builder mode may modify.
// Imported by hooks/tdd-guard.mjs (PreToolUse hook) and by the server's git backstop.
// Paths are project-relative, forward slashes, compared case-insensitively.
// The stack-specific lists come from the project's stack manifest ("paths"); these apply to every stack.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Never written by the builder, whatever the stack. */
export const NEVER = [
  '.git', '.git/**', 'tdd/**', 'claude.md', 'stack.json',
  '.env*', '**/.env*', '.data/**', '**/.data/**',
  '.gitignore', '.claude/**', '.tmp/**',
];

export const READ_DENY = ['.env*', '**/.env*'];

/**
 * The write policy for a stack's `paths`:
 *   build: app + contracts; test-author: tests + locators + contracts; test-repair: locators.
 *   never: the generic list + the stack's never, harness and host-managed files.
 */
export function policyFrom(paths) {
  const contracts = paths.contracts ?? [];
  const locators = paths.locators ?? [];
  return {
    never: [...NEVER, ...(paths.never ?? []), ...(paths.harness ?? []), ...(paths.hostManaged ?? [])],
    allow: {
      'build': [...(paths.app ?? []), ...contracts],
      'test-author': [...(paths.tests ?? []), ...locators, ...contracts],
      'test-repair': [...locators],
    },
    hostManaged: [...(paths.hostManaged ?? [])],
    appendOnly: [...contracts],
  };
}

/**
 * Setup mode, before a stack exists: the builder writes the skeleton and the test harness anywhere in the
 * project except the generic never-list. It returns the manifest as its answer; the host writes stack.json.
 */
export function setupPolicy() {
  return { never: [...NEVER], allow: { setup: ['**'] }, hostManaged: [], appendOnly: [] };
}

let defaultPolicy;
/** The policy of the default preset, for projects without a stack.json. */
export function defaultPolicyFor() {
  if (!defaultPolicy) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const m = JSON.parse(fs.readFileSync(path.join(here, '..', 'presets', 'web-react-express', 'stack.json'), 'utf8'));
    defaultPolicy = policyFrom(m.paths);
  }
  return defaultPolicy;
}

/** Minimal glob: ** = any path segments, * = within one segment. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else { re += '.*'; }
      } else {
        re += '[^/]*';
      }
    } else if ('.+?^${}()|[]\\'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$', 'i');
}

export function matchAny(rel, globs) {
  return globs.some(g => globToRegExp(g).test(rel));
}

/**
 * Decides whether `rel` (project-relative) may be modified in `mode` under `policy`.
 * Returns { ok: true } or { ok: false, reason }.
 */
export function mayWrite(mode, rel, policy = defaultPolicyFor()) {
  const allow = policy.allow[mode];
  if (!allow) return { ok: false, reason: `unknown mode ${mode}` };
  if (matchAny(rel, policy.never)) {
    return { ok: false, reason: `${rel} is host-owned and may not be modified. Allowed in ${mode} mode: ${allow.join(', ')}` };
  }
  if (!matchAny(rel, allow)) {
    return { ok: false, reason: `may not modify ${rel}. Allowed in ${mode} mode: ${allow.join(', ')}` };
  }
  return { ok: true };
}
