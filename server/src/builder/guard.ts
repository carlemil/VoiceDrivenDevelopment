import fs from 'node:fs';
import path from 'node:path';
import type { Mode, StackManifest } from '@tdd/shared';
import { matchAny, mayWrite, policyFrom } from '../../../hooks/rules.mjs';
import type { Git } from '../projects/git.ts';
import { exec } from '../util/proc.ts';

/**
 * Git backstop, run after every builder run. Anything the builder changed that its mode may not write
 * is reverted, whatever path it took to get there. Contract files (stable handles) must stay append-only.
 */
export async function enforceWritePolicy(git: Git, projectDir: string, mode: Mode, stack: StackManifest): Promise<string[]> {
  const policy = policyFrom(stack.paths);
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

/** A contract file may gain keys, never lose or change one; values are strings. */
async function appendOnly(projectDir: string, rel: string): Promise<boolean> {
  const head = await exec('git', ['show', `HEAD:${rel}`], { cwd: projectDir });
  let before: Record<string, unknown> = {};
  let after: Record<string, unknown>;
  try { before = head.code === 0 ? JSON.parse(head.stdout) : {}; } catch { before = {}; }
  try { after = JSON.parse(fs.readFileSync(path.join(projectDir, rel), 'utf8')); } catch { return false; }
  if (typeof after !== 'object' || after === null || Array.isArray(after)) return false;
  return Object.entries(before).every(([k, v]) => after[k] === v) && Object.values(after).every(v => typeof v === 'string');
}
