// Single source of truth for which project paths each builder mode may modify.
// Imported by hooks/tdd-guard.mjs (PreToolUse hook) and by the server's git backstop.
// Paths are project-relative, forward slashes, compared case-insensitively.

export const NEVER = [
  '.git', '.git/**', '**/node_modules/**', 'node_modules/**', 'tdd/**', 'claude.md',
  'package.json', '**/package.json', 'package-lock.json', '**/package-lock.json',
  '*.config.*', '**/*.config.*', 'tests/fixtures/**', '.env*', '**/.env*', '.data/**', '**/.data/**',
  '.gitignore', '.claude/**', '.tmp/**', '**/tsconfig.json',
];

export const ALLOW = {
  'build': ['app/web/src/**', 'app/api/src/**', 'contracts/testids.json'],
  'test-author': ['tests/e2e/**', 'tests/api/**', 'tests/locators/**', 'contracts/testids.json'],
  'test-repair': ['tests/locators/**'],
  'interview': [], // read-only
};

export const BUILD_DENY = ['app/api/src/host/**', 'app/api/src/server.ts'];

export const READ_DENY = ['.env*', '**/.env*'];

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
 * Decides whether `rel` (project-relative) may be modified in `mode`.
 * Returns { ok: true } or { ok: false, reason }.
 */
export function mayWrite(mode, rel) {
  const allow = ALLOW[mode];
  if (!allow) return { ok: false, reason: `unknown mode ${mode}` };
  if (matchAny(rel, NEVER) || (mode === 'build' && matchAny(rel, BUILD_DENY))) {
    return { ok: false, reason: `${rel} is host-owned and may not be modified. Allowed in ${mode} mode: ${allow.join(', ')}` };
  }
  if (!matchAny(rel, allow)) {
    return { ok: false, reason: `may not modify ${rel}. Allowed in ${mode} mode: ${allow.join(', ')}` };
  }
  return { ok: true };
}
