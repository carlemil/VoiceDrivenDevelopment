// End-to-end smoke test of a builder-chosen stack, driven through the UI against the fake builder's "cli"
// scenario: propose a stack (after a validation round), reject it, approve the next one, then claims, tests from
// a TAP report, a refactor with tests/ unchanged and a locator repair, all on a Node command-line program.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SMOKE_CLI } from './playwright.smoke.config';

const projectDir = path.join(SMOKE_CLI.projectsDir, 'greeter');
const phase = (page: Page) => page.getByRole('status', { name: 'Phase' });
const git = (...args: string[]) => execFileSync('git', args, { cwd: projectDir, encoding: 'utf8' });

async function say(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message input' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

const contract = (): Record<string, string> => JSON.parse(fs.readFileSync(path.join(projectDir, 'tests', 'contracts', 'commands.json'), 'utf8'));

function logEvents(): { type: string; [k: string]: unknown }[] {
  return fs.readFileSync(path.join(projectDir, 'tdd', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
}

test('let the builder choose a CLI stack, then verify, test, refactor and repair', async ({ page, request }) => {
  await page.goto('/');

  // create with "Let the builder choose": nothing is installed or started yet
  await page.getByRole('button', { name: 'Create project' }).click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByRole('textbox', { name: 'New project name' }).fill('greeter');
  await dialog.getByRole('combobox', { name: 'Stack' }).selectOption({ label: 'Let the builder choose' });
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(phase(page)).toContainText('Ready');
  const panel = page.getByRole('region', { name: 'Prototype panel' });
  await expect(panel.getByText('Say what you want to build.')).toBeVisible();
  expect(fs.existsSync(path.join(projectDir, 'stack.json'))).toBe(false);
  expect((await request.post(`http://127.0.0.1:${SMOKE_CLI.hostPort}/api/projects/greeter/tests/run`, { data: {} })).status()).toBe(409);

  // setup: the first manifest has a problem the host sends back; the second needs a missing program
  await say(page, 'A command-line greeter');
  await expect(phase(page)).toContainText('Waiting for your stack approval');
  const card = page.getByRole('region', { name: 'Proposed stack' });
  await expect(card.getByRole('heading', { name: 'Proposed stack: Node CLI with formatter' })).toBeVisible();
  await expect(card.getByText('not found; installed after you approve with:')).toBeVisible();
  await expect(card.getByText('node --test --test-reporter=tap ${files}')).toBeVisible();
  expect(fs.existsSync(path.join(projectDir, 'stack.json'))).toBe(false);

  // reject: the builder gets the comment and proposes again
  await card.getByRole('button', { name: 'Reject…' }).click();
  await card.getByRole('textbox', { name: 'What should change in the stack' }).fill('no extra tools, please');
  await card.getByRole('button', { name: 'Send to the builder' }).click();
  await expect(card.getByRole('heading', { name: 'Proposed stack: Node CLI' })).toBeVisible();
  await expect(card.getByText('Locked after setup:')).toBeVisible();
  await expect(card.getByText('Not committed (added to .gitignore):')).toBeVisible();
  await card.getByRole('button', { name: 'Approve stack' }).click();

  // approved: the first message is built, and the program's output shows in the Prototype panel
  await expect(phase(page)).toContainText('Waiting for your verdicts');
  expect(JSON.parse(fs.readFileSync(path.join(projectDir, 'stack.json'), 'utf8')).name).toBe('Node CLI');
  expect(fs.readFileSync(path.join(projectDir, '.gitignore'), 'utf8')).toContain('out/');
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('Approved the stack: Node CLI.')).toBeVisible();
  const output = panel.getByRole('log', { name: 'Program output' });
  await expect(output.getByText('Hello!').first()).toBeVisible();
  await panel.getByRole('button', { name: 'Run' }).click();
  await expect(output.getByText('Hello!')).not.toHaveCount(0);

  const claims = page.getByRole('list', { name: 'Claims to check' });
  await expect(claims.getByRole('listitem', { name: /^Claim C-/ })).toHaveCount(2);
  await page.getByRole('button', { name: 'Mark works C-0001' }).click();
  await page.getByRole('button', { name: 'Mark works C-0002' }).click();

  // tests from the TAP report, mapped to claims by the [C-id] in their names
  await expect(phase(page)).toContainText('Ready');
  const results = page.getByRole('list', { name: 'Test results' });
  await expect(results.getByRole('listitem')).toHaveCount(2);
  await expect(results.getByText('passed')).toHaveCount(2);
  // the build left "--version" out of the contract; the handle lint sent C-0002's test back, and the author listed it
  expect(fs.readdirSync(path.join(projectDir, 'tdd', 'runs')).some(f =>
    fs.readFileSync(path.join(projectDir, 'tdd', 'runs', f), 'utf8').includes('handle \\"--version\\" is not listed in tests/contracts/commands.json'))).toBe(true);
  expect(Object.keys(contract())).toEqual(['hello', 'greet', '--version']);
  const testsCommit = git('rev-parse', 'HEAD').trim();

  // refactor: tests stay green and untouched
  await say(page, 'Move the greeting into its own module');
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('I moved the greeting into its own module')).toBeVisible();
  await expect(phase(page)).toContainText('Ready');
  await expect(results.getByText('passed')).toHaveCount(2);
  expect(git('diff', testsCommit, 'HEAD', '--', 'tests/')).toBe('');
  expect(fs.existsSync(path.join(projectDir, 'src', 'greet.js'))).toBe(true);

  // rename: C-0001's locator (the command words) breaks and is repaired
  await say(page, 'Call the greet command hi instead');
  await expect(page.getByRole('button', { name: 'Accept repair C-0001' })).toBeVisible();
  await expect(page.getByLabel('Repair diff C-0001')).toContainText("['hi', name]");
  expect(Object.keys(contract())).toContain('hi');
  await page.getByRole('button', { name: 'Accept repair C-0001' }).click();
  await expect(phase(page)).toContainText('Waiting for your verdicts');
  await expect(results.getByText('passed')).toHaveCount(2);
  await page.getByRole('button', { name: 'Outdated by my messages C-0003' }).click();
  await expect(phase(page)).toContainText('Ready');

  // the record
  const types = logEvents().map(e => e.type);
  for (const t of ['stack_proposed', 'stack_rejected', 'stack_approved', 'utterance', 'build', 'claim', 'verification', 'test_authored', 'test_run', 'test_repair']) {
    expect(types).toContain(t);
  }
  expect(types).not.toContain('guard_revert');
  expect(types.filter(t => t === 'stack_proposed')).toHaveLength(2);
  const gitLog = git('log', '--oneline');
  expect(gitLog).toMatch(/iter-0: stack Node CLI/);
  expect(gitLog).toMatch(/tests: C-0001 C-0002/);
  expect(gitLog).toMatch(/repair: C-0001/);
  // the harness written during setup was never changed afterwards
  expect(git('log', '--format=%s', '--', 'tests/harness/').trim().split('\n')).toEqual(['iter-0: stack Node CLI']);
});
