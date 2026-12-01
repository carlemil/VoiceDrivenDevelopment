import fs from 'node:fs';
import path from 'node:path';
import type { Mode } from '@tdd/shared';
import { mayWrite } from '../../../hooks/rules.mjs';
import type { Git } from '../projects/git.ts';
import { exec } from '../util/proc.ts';

/**
 * Git backstop, run after every builder run. Anything the builder changed that its mode may not write
 * is reverted, whatever path it took to get there. contracts/testids.json must stay append-only.
 */
export async function enforceWritePolicy(git: Git, projectDir: string, mode: Mode): Promise<string[]> {
  // Only the builder-facing trees are policed here; the host itself changes package.json / package-lock.json.
  // Writes anywhere else are already denied by the PreToolUse hook.
  const changed = (await git.changedPaths()).filter(p => /^(app|tests|contracts)\//.test(p));
  const reverted = changed.filter(p => !mayWrite(mode, p).ok);

  if (changed.includes('contracts/testids.json') && !reverted.includes('contracts/testids.json')) {
    if (!(await testidsAppendOnly(projectDir))) reverted.push('contracts/testids.json');
  }
  await git.revert(reverted);
  return reverted;
}

async function testidsAppendOnly(projectDir: string): Promise<boolean> {
  const head = await exec('git', ['show', 'HEAD:contracts/testids.json'], { cwd: projectDir });
  let before: Record<string, unknown> = {};
  let after: Record<string, unknown>;
  try { before = head.code === 0 ? JSON.parse(head.stdout) : {}; } catch { before = {}; }
  try { after = JSON.parse(fs.readFileSync(path.join(projectDir, 'contracts', 'testids.json'), 'utf8')); } catch { return false; }
  if (typeof after !== 'object' || after === null || Array.isArray(after)) return false;
  return Object.entries(before).every(([k, v]) => after[k] === v) && Object.values(after).every(v => typeof v === 'string');
}
