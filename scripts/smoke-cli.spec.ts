// End-to-end smoke test of a builder-chosen stack, driven through the UI against the fake builder's "cli"
// scenario: propose a stack (after a validation round), reject it, approve the next one, then claims, tests from
// a TAP report, a refactor with tests/ unchanged and a locator repair, all on a Node command-line program.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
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

  // a new project has no stack: nothing is installed or started until the builder proposes one and you approve it
  await page.getByRole('button', { name: 'Create project' }).click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByRole('textbox', { name: 'New project name' }).fill('greeter');
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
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

test('import a git repository through the menu, and a plain folder through the API', async ({ page, request }) => {
  // sources outside the host: a repository whose files collide with the host's own, and a folder with node_modules
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'vdd-import-'));
  const repo = path.join(src, 'Imp Repo');
  fs.mkdirSync(path.join(repo, 'tdd'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'app.py'), "print('committed')\n");
  fs.writeFileSync(path.join(repo, 'stack.json'), '{ "name": "never approved" }\n');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'Use tabs.\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist\n');
  fs.writeFileSync(path.join(repo, 'tdd', 'old.txt'), 'x\n');
  const srcGit = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  srcGit('init', '-q', '-b', 'main');
  srcGit('add', '-A');
  srcGit('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'their first commit');
  fs.writeFileSync(path.join(repo, 'app.py'), "print('not committed')\n");
  const folder = path.join(src, 'imp-folder');
  fs.mkdirSync(path.join(folder, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'main.js'), 'console.log(1)\n');
  fs.writeFileSync(path.join(folder, 'node_modules', 'x', 'index.js'), '\n');

  await page.goto('/');
  await page.locator('summary[aria-label="Settings"]').click();
  await page.getByRole('button', { name: 'Import project…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import project' });
  await dialog.getByRole('textbox', { name: 'Import from' }).fill(repo);
  await expect(dialog.getByRole('status')).toContainText('A git repository on this computer');
  await expect(dialog.getByRole('textbox', { name: 'Imported project name' })).toHaveValue('imp-repo');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page).toHaveURL(/#imp-repo$/);
  await expect(page.getByRole('region', { name: 'Prototype panel' }).getByText('Say what you want to do with it')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText(`Imported the code from ${repo}.`)).toBeVisible();

  // the clone: history kept, only committed work, host files merged, the unapproved stack.json renamed
  const dir = path.join(SMOKE_CLI.projectsDir, 'imp-repo');
  const impGit = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  expect(impGit('log', '--format=%s')).toMatch(/iter-0: import from[\s\S]*their first commit/);
  expect(fs.readFileSync(path.join(dir, 'app.py'), 'utf8')).toContain('committed');
  expect(fs.readFileSync(path.join(dir, 'app.py'), 'utf8')).not.toContain('not committed');
  expect(fs.existsSync(path.join(dir, 'stack.json'))).toBe(false);
  expect(impGit('show', 'HEAD:stack.imported.json')).toContain('never approved');
  expect(() => impGit('show', 'HEAD:stack.json')).toThrow();
  const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  expect(claude.startsWith('# Project conventions')).toBe(true);
  expect(claude).toContain('Use tabs.');
  expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').split(/\r?\n/)).toEqual(expect.arrayContaining(['dist', 'tdd/', '.data/', '.tmp/']));
  expect(impGit('ls-files')).not.toMatch(/^tdd\//m);
  expect(impGit('status', '--porcelain')).toBe('');
  // the original is untouched
  expect(srcGit('log', '--format=%s').trim()).toBe('their first commit');
  expect(srcGit('status', '--porcelain')).toMatch(/app\.py/);
  expect(fs.existsSync(path.join(repo, 'stack.json'))).toBe(true);

  // a plain folder through the API: copied without node_modules, into a new repository
  const res = await request.post('/api/projects/import', { data: { source: folder } });
  expect(res.status()).toBe(201);
  expect((await res.json()).name).toBe('imp-folder');
  const fdir = path.join(SMOKE_CLI.projectsDir, 'imp-folder');
  expect(fs.existsSync(path.join(fdir, 'main.js'))).toBe(true);
  expect(fs.existsSync(path.join(fdir, 'node_modules'))).toBe(false);
  expect(execFileSync('git', ['log', '--format=%s'], { cwd: fdir, encoding: 'utf8' }).trim()).toMatch(/^iter-0: import from/);
  expect(fs.existsSync(path.join(folder, 'node_modules', 'x', 'index.js'))).toBe(true);

  // refused: the same name again, a relative path, the projects folder itself
  expect((await request.post('/api/projects/import', { data: { source: folder } })).status()).toBe(409);
  expect((await request.get(`/api/import/check?source=${encodeURIComponent('some\relative\dir')}`)).status()).toBe(400);
  expect((await request.get(`/api/import/check?source=${encodeURIComponent(fdir)}`)).status()).toBe(400);
  fs.rmSync(src, { recursive: true, force: true });
});
