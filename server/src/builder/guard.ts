import fs from 'node:fs';
import path from 'node:path';
import type { Mode } from '@tdd/shared';
import { matchAny, mayWrite, type WritePolicy } from '../../../hooks/rules.mjs';
import type { Git } from '../projects/git.ts';
import { exec } from '../util/proc.ts';

/**
 * Git backstop, run after every builder run. Anything the builder changed that its mode may not write
 * is reverted, whatever path it took to get there. Contract files (stable handles) must stay append-only.
 */
export async function enforceWritePolicy(git: Git, projectDir: string, mode: Mode, policy: WritePolicy): Promise<string[]> {
  // The host itself changes the host-managed files (package lists, lock files); leave those alone.
  const changed = (await git.changedPaths()).filter(p => !matchAny(p, policy.hostManaged));
  const reverted = changed.filter(p => !mayWrite(mode, p, policy).ok);

  for (const contract of policy.appendOnly) {
    const hit = changed.find(p => p.toLowerCase() === contract.toLowerCase());
    if (hit && !reverted.includes(hit) && !(await appendOnly(projectDir, hit))) reverted.push(hit);
  }
  await git.revert(reverted);
  return reverted;
}

/**
 * A contract file is a JSON object that may gain keys at any depth (and items at the end of a list), but never
 * lose or change what it had.
 */
async function appendOnly(projectDir: string, rel: string): Promise<boolean> {
  const head = await exec('git', ['show', `HEAD:${rel}`], { cwd: projectDir });
  let before: unknown = {};
  let after: unknown;
  try { before = head.code === 0 ? JSON.parse(head.stdout) : {}; } catch { before = {}; }
  try { after = JSON.parse(fs.readFileSync(path.join(projectDir, rel), 'utf8')); } catch { return false; }
  if (typeof after !== 'object' || after === null || Array.isArray(after)) return false;
  return keeps(before, after);
}

export function keeps(before: unknown, after: unknown): boolean {
  if (Array.isArray(before)) return Array.isArray(after) && before.every((v, i) => keeps(v, after[i]));
  if (before && typeof before === 'object') {
    if (!after || typeof after !== 'object' || Array.isArray(after)) return false;
    const a = after as Record<string, unknown>;
    return Object.entries(before).every(([k, v]) => k in a && keeps(v, a[k]));
  }
  return before === after;
}
