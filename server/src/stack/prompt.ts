import fs from 'node:fs';
import path from 'node:path';
import { restartableProcess, type Mode, type StackManifest } from '@tdd/shared';
import { config } from '../config.ts';

const list = (globs: string[]) => globs.length ? globs.map(g => `\`${g}\``).join(', ') : '_none_';

/** The "This project's stack" section of a builder-chosen stack's system prompt. */
export function stackSection(mode: Mode, m: StackManifest): string {
  const lines = ['## This project\'s stack', '', `**${m.name}**`, ''];
  const restart = restartableProcess(m.processes)?.label;
  const buttons = [
    m.preview.kind === 'url' ? '"Reload prototype" (reloads the page only; the program keeps running)' : m.processes.length ? '"Run" / "Stop"' : '',
    restart ? `"Restart ${restart}" (restarts the program; use it in the steps of a \`persisted\` claim)` : '',
  ].filter(Boolean);
  lines.push(`- The user sees: ${m.preview.kind === 'url' ? 'a web page in a frame' : m.preview.kind === 'window' ? 'the program\'s own window on their desktop' : 'the program\'s output'}, plus an Output panel with what the program prints.`);
  if (buttons.length) lines.push(`- Buttons the user has: ${buttons.join(', ')}.`);
  if (mode === 'build') {
    lines.push(`- You may write: ${list([...m.paths.app, ...m.paths.contracts])}.`);
    lines.push(!m.dependencies
      ? '- The host manages no package list; leave `dependencies` empty.'
      : m.dependencies.format === 'requirements'
        ? `- The host manages \`${m.dependencies.file}\` (never edit it). To add a package, list it in \`dependencies\`: \`name\` as on PyPI (extras allowed, e.g. \`uvicorn[standard]\`), \`version\` a pip specifier such as \`>=3.5,<4\`, no \`workspace\`. The host adds it and reinstalls before checking your build.`
        : `- The host manages \`${m.dependencies.file}\` (never edit it). To add a package, list it in \`dependencies\` (\`name\`, \`version\` range, \`dev\` for tooling, no \`workspace\`). The host adds it and reinstalls before checking your build.`);
    lines.push(`- After every build the host runs ${m.checkName}; its errors come back to you.`);
  } else {
    lines.push(`- Test files: ${list(m.test.files)}; you may write ${list(m.paths.tests)}.`);
    if (m.paths.locators.length) lines.push(`- Locator modules: ${list(m.paths.locators)}${m.paths.locatorFile ? `, one per claim at \`${m.paths.locatorFile}\`` : ''}.`);
    if (m.paths.contracts.length) lines.push(`- Contract files (append only): ${list(m.paths.contracts)}.`);
    if (m.paths.harness.length) lines.push(`- Harness (read-only, use it): ${list(m.paths.harness)}.`);
  }
  if (m.paths.harness.length && mode === 'build') lines.push(`- Host-locked: ${list(m.paths.harness)}.`);
  const note = mode === 'build' ? m.notes.build : mode === 'test-author' ? m.notes.tests : mode === 'test-repair' ? m.notes.repair : undefined;
  if (note) lines.push('', '### Conventions', '', note.trim());
  return lines.join('\n') + '\n';
}

/**
 * The system prompt file for a run. Presets keep their own prompts (prompts/<mode>.system.md); a stack the
 * builder chose gets the stack-neutral prompt plus a section rendered from its manifest, written to tdd/runs/.
 */
export function systemPromptFile(mode: Mode, m: StackManifest | undefined, projectDir: string): string | undefined {
  if (!m || m.template || !['build', 'test-author', 'test-repair'].includes(mode)) return undefined;
  const generic = fs.readFileSync(path.join(config.promptsDir, 'generic', `${mode}.system.md`), 'utf8');
  const file = path.join(projectDir, 'tdd', 'runs', `${mode}.system.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${generic.trimEnd()}\n\n${stackSection(mode, m)}`);
  return file;
}
