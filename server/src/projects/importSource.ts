import fs from 'node:fs';
import path from 'node:path';
import type { ImportSourceInfo } from '@tdd/shared';

/** Where an imported project's code comes from. */
export type ImportSource =
  | { kind: 'remote'; url: string }
  | { kind: 'repo'; dir: string }
  | { kind: 'folder'; dir: string };

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

const HOSTS = 'github\\.com|gitlab\\.com|bitbucket\\.org|codeberg\\.org';

/**
 * Reads what you typed into Import project:
 * - `https://github.com/owner/repo`, `github.com/owner/repo` or `owner/repo` (GitHub), or `git@host:owner/repo.git`
 *   → cloned;
 * - the full path of a folder with a `.git` → cloned, so the original repository is not touched;
 * - the full path of any other folder → copied.
 * `forbidden` are folders an import may not come from or contain (the projects folder, the host itself).
 */
export function classifySource(raw: string, forbidden: string[] = []): ImportSource {
  const s = raw.trim().replace(/^["']|["']$/g, '');
  if (!s) throw bad('Give a GitHub address or the full path of a folder.');
  if (s.startsWith('-')) throw bad('That is not an address or a folder.');
  if (/^https:\/\/[^\s/]+\/\S+$/i.test(s)) return { kind: 'remote', url: s };
  if (/^(?:http|ext|file|fd):/i.test(s) || /::/.test(s)) throw bad('Use an https:// address (or git@…) for a repository on the web.');
  if (new RegExp(`^(?:${HOSTS})/[\\w.-]+/[\\w.-]+/?$`, 'i').test(s)) return { kind: 'remote', url: `https://${s.replace(/\/$/, '')}` };
  if (/^git@[\w.-]+:[\w./-]+$/.test(s) || /^ssh:\/\/[^\s]+$/i.test(s)) return { kind: 'remote', url: s };
  if (/^[\w.-]+\/[\w.-]+$/.test(s) && !/^\.\.?\//.test(s)) return { kind: 'remote', url: `https://github.com/${s}` };
  if (!path.isAbsolute(s)) throw bad('Give the full path of the folder, for example D:\\code\\my-app.');
  const dir = path.resolve(s);
  let stat: fs.Stats;
  try { stat = fs.statSync(dir); } catch { throw bad(`There is no folder ${dir}.`, 404); }
  if (!stat.isDirectory()) throw bad(`${dir} is a file, not a folder.`);
  for (const f of forbidden) {
    if (isInside(dir, f)) throw bad(`Import from a folder outside ${f}.`);
    if (isInside(f, dir)) throw bad(`${dir} contains ${f}; pick the project's own folder.`);
  }
  return fs.existsSync(path.join(dir, '.git')) ? { kind: 'repo', dir } : { kind: 'folder', dir };
}

/** True if `child` is `parent` or inside it (case-insensitive on Windows). */
export function isInside(child: string, parent: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  const rel = path.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A project name from the repository or folder name: lowercase, with anything not allowed turned into dashes. */
export function suggestName(src: ImportSource): string {
  const base = src.kind === 'remote'
    ? src.url.replace(/[/\\]+$/, '').split(/[/:]/).pop()!.replace(/\.git$/i, '')
    : path.basename(src.dir);
  return base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9_-]+$/g, '').slice(0, 40) || 'imported';
}

export function describeSource(src: ImportSource): ImportSourceInfo {
  const label = src.kind === 'remote' ? src.url : src.dir;
  const kind = src.kind === 'remote' ? 'A repository to clone' : src.kind === 'repo' ? 'A git repository on this computer, to clone' : 'A folder, to copy';
  return { kind: src.kind, label, description: kind, name: suggestName(src) };
}
