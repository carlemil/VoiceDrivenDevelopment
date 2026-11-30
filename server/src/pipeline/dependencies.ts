// Adds the packages a build asked for to the stack's package list. Returns what was actually added
// (packages already listed are left as they are). The caller then runs the stack's install steps.
import fs from 'node:fs';
import type { Dependency } from '@tdd/shared';

/** package.json: dependencies / devDependencies. */
export function addNpm(file: string, deps: Dependency[]): string[] {
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, string>>;
  const added: string[] = [];
  for (const d of deps) {
    const key = d.dev ? 'devDependencies' : 'dependencies';
    pkg[key] ??= {};
    if (pkg[key][d.name]) continue;
    pkg[key][d.name] = d.version ?? 'latest';
    added.push(d.name);
  }
  if (added.length) fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
  return added;
}

/** PyPI names compare case-insensitively, with runs of "-", "_" and "." equal (PEP 503); extras don't count. */
const pypiKey = (name: string) => name.replace(/\[.*$/, '').toLowerCase().replace(/[-_.]+/g, '-');

/** The requirement a line names: "Flask>=3.0,<4  # web" → "flask". Options (-r, -e, --index-url) name none. */
function lineKey(line: string): string | undefined {
  const m = line.replace(/#.*$/, '').trim().match(/^[A-Za-z0-9][A-Za-z0-9._-]*/);
  return m ? pypiKey(m[0]) : undefined;
}

/** "3.5" → "==3.5", ">=3.5,<4" stays, "latest" or nothing → no specifier. */
function specifier(version: string | undefined): string {
  const v = version?.trim();
  if (!v || v === 'latest' || v === '*') return '';
  return /^[<>=!~]/.test(v) ? v : `==${v}`;
}

/** requirements.txt: one requirement per line, appended at the end. */
export function addRequirements(file: string, deps: Dependency[]): string[] {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(text.split(/\r?\n/).map(lineKey).filter((k): k is string => !!k));
  const lines: string[] = [];
  for (const d of deps) {
    const key = pypiKey(d.name);
    if (have.has(key)) continue;
    have.add(key);
    lines.push(`${d.name}${specifier(d.version)}`);
  }
  if (lines.length) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const head = text && !/\r?\n$/.test(text) ? text + eol : text;
    fs.writeFileSync(file, head + lines.join(eol) + eol);
  }
  return lines;
}
