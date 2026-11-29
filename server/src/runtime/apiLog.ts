import fs from 'node:fs';
import path from 'node:path';
import type { ApiLogEntry } from '@tdd/shared';

/** An HTTP log entry from a program output line that starts with the stack's apiLogPrefix. */
export function parseApiLine(line: string, prefix: string): ApiLogEntry | undefined {
  if (!line.startsWith(prefix)) return undefined;
  try {
    const e = JSON.parse(line.slice(prefix.length)) as ApiLogEntry;
    return typeof e.method === 'string' && typeof e.path === 'string' ? e : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the live instance's API log: in memory for the UI, on disk in tdd/api-log.jsonl. */
export class ApiLogStore {
  private readonly file: string;
  private entries: ApiLogEntry[] = [];

  constructor(projectDir: string) {
    this.file = path.join(projectDir, 'tdd', 'api-log.jsonl');
    try {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).slice(-500);
      for (const l of lines) {
        try { this.entries.push(JSON.parse(l) as ApiLogEntry); } catch { /* skip */ }
      }
    } catch { /* no log yet */ }
  }

  add(entry: ApiLogEntry) {
    this.entries.push(entry);
    if (this.entries.length > 1000) this.entries.splice(0, this.entries.length - 1000);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(entry) + '\n');
  }

  since(ts?: string): ApiLogEntry[] {
    return ts ? this.entries.filter(e => e.ts > ts) : [...this.entries];
  }

  /** Entries matching a claim's filter, e.g. {method:'POST', pathPattern:'/api/todos'} (`*` = one segment). */
  matching(filter: { method: string; pathPattern: string }, sinceTs?: string): ApiLogEntry[] {
    const re = new RegExp('^' + filter.pathPattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '(\\?.*)?$');
    return this.since(sinceTs).filter(e => e.method.toUpperCase() === filter.method.toUpperCase() && re.test(e.path));
  }
}
