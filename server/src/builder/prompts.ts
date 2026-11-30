import { z } from 'zod';
import {
  BuildOutputSchema, SetupOutputSchema, SummarizeOutputSchema, TestAuthorOutputSchema, TestRepairOutputSchema,
  type ApiLogEntry, type Claim, type Mode,
} from '@tdd/shared';

/** JSON schemas for --json-schema, generated from the zod schemas so the two can never drift. */
const zodByMode = {
  'setup': SetupOutputSchema,
  'build': BuildOutputSchema,
  'test-author': TestAuthorOutputSchema,
  'test-repair': TestRepairOutputSchema,
  'summarize': SummarizeOutputSchema,
} as const;

export function schemaFor(mode: Mode): object {
  // The setup answer is a manifest: fields with defaults may be left out, so describe its input shape.
  const s = z.toJSONSchema(zodByMode[mode], { target: 'draft-7', ...(mode === 'setup' ? { io: 'input' as const } : {}) }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export function parseOutput<M extends Mode>(mode: M, value: unknown) {
  return zodByMode[mode].safeParse(value) as z.ZodSafeParseResult<z.infer<(typeof zodByMode)[M]>>;
}

const block = (title: string, body: string) => `## ${title}\n\n${body.trim() || '_None._'}\n`;

export interface BuildPromptInput {
  project: string;
  iteration: number;
  decisionsMd: string;
  sinceLastBuild: string[];
  freshSession: boolean;
  files?: string[];
  nextClaimId: string;
}

export function buildPrompt(i: BuildPromptInput): string {
  const parts = [
    `# Project ${i.project}, iteration ${i.iteration}`,
    '',
    block('Decisions (authoritative)', i.decisionsMd.replace(/^# .*\n/, '')),
    block('Since last build', i.sinceLastBuild.map(s => `- ${s.replace(/\n/g, '\n  ')}`).join('\n')),
  ];
  if (i.freshSession && i.files) {
    parts.push(block('Files in the project (git ls-files)', i.files.map(f => `- ${f}`).join('\n')));
  }
  parts.push(block('Task', [
    'Update the prototype to satisfy the new requests while preserving every confirmed behaviour,',
    'then return the structured answer.',
    `Give each claim a tmpId like t1, t2; the host assigns real ids starting at ${i.nextClaimId}.`,
    'If you change a confirmed behaviour on purpose, list its id in that claim\'s `supersedes`.',
  ].join('\n')));
  return parts.join('\n');
}

export function interviewAnswersPrompt(answers: { question: string; answer: string }[]): string {
  return [
    'The user answered your questions:',
    '',
    ...answers.map(a => `- ${a.question}\n  → ${a.answer}`),
    '',
    'Now build, then return the structured answer with mode "built".',
  ].join('\n');
}

export function compileFixPrompt(errors: string, checkName = 'the TypeScript compiler'): string {
  return [
    `The host ran ${checkName} and it reported errors. Fix them without changing behaviour,`,
    'then return the structured answer again (same claims, same tmpIds, with any extra changed files).',
    '',
    '```',
    errors.slice(0, 12_000),
    '```',
  ].join('\n');
}

export const RECOVER_PROMPT = 'Your previous answer did not include a valid structured answer. Return only the structured answer for the work you just did. Do not change any files.';

export const INTERRUPTED_PROMPT = 'You were interrupted before finishing. Finish the remaining work quickly and return the structured answer.';

export interface TestAuthorInput {
  claims: Claim[];
  apiLog: Record<string, ApiLogEntry[]>;
  ariaSnapshot: string;
  testids: string;
  existingTests: string[];
}

export function testAuthorPrompt(i: TestAuthorInput): string {
  const claims = i.claims.map(c => {
    const lines = [
      `### ${c.id} (${c.evidence})`,
      c.text,
      '',
      'How the user verified it:',
      ...c.verifyHow.map((s, n) => `${n + 1}. ${s}`),
    ];
    if (c.verdict?.comment) lines.push('', `User comment: "${c.verdict.comment}"`);
    if (c.apiLogFilter) lines.push('', `API filter: ${c.apiLogFilter.method} ${c.apiLogFilter.pathPattern}`);
    const log = i.apiLog[c.id];
    if (log?.length) {
      lines.push('', 'API calls observed while the user verified it:', '```json',
        ...log.slice(-5).map(e => JSON.stringify({ method: e.method, path: e.path, status: e.status, reqBody: e.reqBody, resBody: e.resBody })), '```');
    }
    return lines.join('\n');
  });
  return [
    '# Write tests for these confirmed claims',
    '',
    ...claims,
    '',
    block('ARIA snapshot of the running prototype (body)', '```yaml\n' + i.ariaSnapshot + '\n```'),
    block('contracts/testids.json', '```json\n' + i.testids + '\n```'),
    block('Existing test files (do not modify)', i.existingTests.map(f => `- ${f}`).join('\n')),
    'Write one spec and one locator module per claim, then return the structured answer.',
  ].join('\n');
}

export interface TestRepairInput {
  claim: Claim;
  title: string;
  error: string;
  locatorFile: string;
  locatorSource: string;
  specFile: string;
  specSource: string;
  ariaSnapshot: string;
}

export function testRepairPrompt(i: TestRepairInput): string {
  return [
    `# Repair the locators for ${i.claim.id}`,
    '',
    `Claim: ${i.claim.text}`,
    '',
    `Failing test: ${i.title}`,
    '```',
    i.error.slice(0, 6000),
    '```',
    '',
    block(`${i.locatorFile} (you may edit only this file)`, '```ts\n' + i.locatorSource + '\n```'),
    block(`${i.specFile} (read-only)`, '```ts\n' + i.specSource + '\n```'),
    block('ARIA snapshot of the running prototype now', '```yaml\n' + i.ariaSnapshot + '\n```'),
    'If the behaviour the claim describes still exists and only names or structure moved, update the locators.',
    'If the behaviour changed or the element is gone, change nothing and return cannotRepair.',
  ].join('\n');
}

export interface SetupPromptInput {
  project: string;
  messages: string[];
  /** Set for an imported project: where its existing code came from. */
  importedFrom?: string;
}

export function setupPrompt(i: SetupPromptInput): string {
  if (i.importedFrom) {
    return [
      `# Imported project ${i.project}: describe the stack it already uses`,
      '',
      `The code in this folder was imported from ${i.importedFrom}. It is the user's existing program; keep it.`,
      '',
      block('What the user said', i.messages.map(s => `- ${s.replace(/\n/g, '\n  ')}`).join('\n')),
      block('Task', [
        'Read the project first (its README, build files and source layout). Work out the stack it already uses:',
        'the language, how its dependencies are installed, how it is checked or compiled, how it starts and what the user',
        'sees. Propose a manifest for exactly that stack; do not switch to another one unless the user asks.',
        '',
        '- Do not rewrite, move or restyle the existing program. Add only what the host needs: the contract file, a test',
        '  harness in a folder of its own, a minimal test hook in the program if nothing else can reach it, and one',
        '  trivial passing test.',
        '- `paths.app` must cover the existing source so later builds can change it.',
        '- Put the host\'s tests in a folder of their own, and keep the project\'s existing tests out of `test.files` and',
        '  `paths.tests`: they do not start with a [C-xxxx] claim id. Leave them where they are.',
        '- `install.steps` install what the project already declares (its package.json, requirements.txt, Cargo.toml …).',
        '- If there is a stack.imported.json, it is a manifest from an earlier host: use it as a hint only.',
        '',
        'Then return the structured answer with the manifest. Do not build new features yet: after the user approves',
        'the stack, the next run does what they asked for.',
      ].join('\n')),
    ].join('\n');
  }
  return [
    `# New project ${i.project}: choose the stack`,
    '',
    block('What the user said', i.messages.map(s => `- ${s.replace(/\n/g, '\n  ')}`).join('\n')),
    block('Task', [
      'Choose the tech stack, write the skeleton, the test harness and one trivial passing test,',
      'then return the structured answer with the stack manifest. Do not build the features yet:',
      'after the user approves the stack, the next run builds what they asked for.',
    ].join('\n')),
  ].join('\n');
}

export function manifestProblemsPrompt(problems: string[]): string {
  return [
    'The host checked your stack manifest and found problems. Fix them (and any files they concern),',
    'then return the whole structured answer again.',
    '',
    ...problems.map(p => `- ${p}`),
  ].join('\n');
}

export function stackRejectedPrompt(comment: string): string {
  return [
    'The user rejected the proposed stack:',
    '',
    `> ${comment.replace(/\n/g, '\n> ')}`,
    '',
    'Change the stack, the files and the manifest accordingly, then return the whole structured answer again.',
  ].join('\n');
}

export function summarizePrompt(decisionsMd: string): string {
  return [
    'Compress the older entries of this decision log. Keep every id, every active requirement and every rejection.',
    'Merge entries that say the same thing. Return the shortened markdown in `summary`.',
    '',
    decisionsMd,
  ].join('\n');
}
