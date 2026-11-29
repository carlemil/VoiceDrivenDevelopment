import type { Mode } from '@tdd/shared';
import { config } from '../config.ts';

const fwd = (p: string) => p.replace(/\\/g, '/');

/**
 * Settings passed per run with --settings. Under --restricted these are the only settings Claude Code reads,
 * so the PreToolUse guard below is the whole write policy for the run.
 */
export function guardSettings(mode: Mode, projectDir: string) {
  const hook = fwd(config.hookScript);
  const root = fwd(projectDir);
  const cmd = (flags: string) => ({ type: 'command', timeout: 10, command: `node "${hook}" ${flags} --root "${root}"` });
  return {
    hooks: {
      PreToolUse: [
        { matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [cmd(`--mode ${mode}`)] },
        { matcher: 'Read|Glob|Grep', hooks: [cmd('--read-only')] },
        { matcher: 'Bash|PowerShell', hooks: [cmd('--deny-all')] },
      ],
    },
  };
}
