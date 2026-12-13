// End-to-end smoke test of the host, driven through its UI against the scripted fake builder.
// Mirrors docs/USER-GUIDE.md sections 4-9: create a project, interview, verify claims, tests, refactor, repair.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { SMOKE } from './playwright.smoke.config';

const projectDir = path.join(SMOKE.projectsDir, 'demo');
const phase = (page: Page) => page.getByRole('status', { name: 'Phase' });
const frame = (page: Page) => page.frameLocator('iframe[title="Prototype"]');

async function say(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message input' }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

/** Dictates `text` through the microphone button, with a stand-in for the browser's speech recognition. */
async function speak(page: Page, text: string) {
  await page.getByRole('button', { name: 'Start voice input' }).click();
  await page.evaluate(t => {
    const rec = (window as unknown as { __rec: { onresult: (e: unknown) => void } }).__rec;
    rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: t }], { isFinal: true })] });
  }, text);
  await page.getByRole('button', { name: 'Stop voice input' }).click();
  await expect(page.getByRole('textbox', { name: 'Message input' })).toHaveValue(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

function logEvents(): { type: string; channel?: string; claimId?: string; actor?: string }[] {
  return fs.readFileSync(path.join(projectDir, 'tdd', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
}

function logTypes(): string[] {
  return fs.readFileSync(path.join(projectDir, 'tdd', 'log.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).type);
}

test('talk, verify, test, refactor and repair a todo prototype', async ({ page }) => {
  // Headless browsers cannot hear; this stands in for the Web Speech API so the microphone path is exercised.
  await page.addInitScript(() => {
    class FakeRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() { (window as unknown as { __rec: unknown }).__rec = this; }
      start() {}
      stop() { setTimeout(() => this.onend?.(), 0); }
      abort() { setTimeout(() => this.onend?.(), 0); }
    }
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
  });
  await page.goto('/');

  // 4. first project
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('dialog', { name: 'New project' }).getByRole('textbox', { name: 'New project name' }).fill('demo');
  await page.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Create', exact: true }).click();
  await expect(phase(page)).toContainText('Ready', { timeout: 6 * 60_000 }); // npm install + browser install
  expect(fs.existsSync(path.join(projectDir, '.git'))).toBe(true);
  expect(logTypes().slice(0, 2)).toEqual(['project_created', 'servers']);

  await speak(page, 'A todo list where I can add items and they survive a restart');
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('spoken')).toBeVisible();
  expect(logEvents().find(e => e.type === 'utterance')?.channel).toBe('voice');

  // 5. interview
  const questions = page.getByRole('form', { name: 'Builder questions' });
  await expect(questions).toBeVisible();
  await questions.getByRole('radio', { name: 'No, not yet' }).check();
  await questions.getByRole('button', { name: 'Send answers' }).click();

  // 6. verification gate
  await expect(phase(page)).toContainText('Waiting for your verdicts');
  const decisions = page.getByRole('region', { name: 'Decisions' });
  await expect(decisions.getByText('Should todos have a done state? → No, not yet')).toBeVisible();
  const claims = page.getByRole('list', { name: 'Claims to check' });
  await expect(claims.getByRole('listitem', { name: /^Claim C-/ })).toHaveCount(3);
  await expect(page.getByText('Check every claim before the next build')).toBeVisible();

  const app = frame(page);
  await expect(app.getByRole('heading', { name: 'Todos' })).toBeVisible();
  await app.getByLabel('New todo').fill('Buy milk');
  await app.getByRole('button', { name: 'Add' }).click();
  await expect(app.getByRole('list', { name: 'Todos' }).getByText('Buy milk')).toBeVisible();

  const apiLog = page.getByRole('list', { name: 'API requests' });
  await expect(apiLog.getByText('/api/todos').first()).toBeVisible();
  await page.getByRole('button', { name: 'Show in API log C-0002' }).click();
  await expect(page.getByText('Showing POST /api/todos (C-0002)')).toBeVisible();
  await expect(apiLog.getByRole('group').first()).toContainText('201');

  // restart and reload live in the cogwheel Settings menu, which closes after each action
  const settings = page.locator('summary[aria-label="Settings"]');
  await settings.click();
  await page.getByRole('button', { name: 'Restart API' }).click();
  await settings.click();
  await expect(page.getByRole('button', { name: 'Restart API' })).toBeEnabled();
  await page.getByRole('button', { name: 'Reload prototype' }).click();
  await expect(frame(page).getByRole('list', { name: 'Todos' }).getByText('Buy milk')).toBeVisible();

  // C-0002 asks the API log for createdAt, which the scripted API leaves out: Works comes back as fails, with why.
  const c2 = claims.getByRole('listitem', { name: 'Claim C-0002' });
  await expect(c2.getByRole('note')).toContainText('POST /api/todos → 201, with id, text, createdAt');
  await expect(c2.getByText('Open the API log', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Mark works C-0002' }).click();
  // handled claims are folded away by default; opening them is remembered in this browser
  const handled = page.locator('details.history > summary');
  await expect(handled).toContainText('Handled claims');
  await expect(page.getByRole('list', { name: 'Checked claims' })).toBeHidden();
  await handled.click();
  await expect(page.getByRole('list', { name: 'Checked claims' }).getByText('the response has no createdAt')).toBeVisible();
  await page.getByRole('button', { name: 'Mark works C-0001' }).click();
  await page.getByRole('button', { name: 'Mark works C-0003' }).click();

  // 7. tests for the confirmed claims
  await expect(phase(page)).toContainText('Ready');
  const results = page.getByRole('list', { name: 'Test results' });
  await expect(results.getByRole('listitem')).toHaveCount(2);
  await expect(results.getByText('passed')).toHaveCount(2);
  await expect(decisions.getByText(/Rejected C-0002/)).toBeVisible();
  const decisionsMd = fs.readFileSync(path.join(projectDir, 'tdd', 'DECISIONS.md'), 'utf8');
  expect(decisionsMd).toContain('API log check: POST /api/todos answered 201 but the response has no createdAt');
  expect(logEvents().find(e => e.type === 'verification' && e.claimId === 'C-0002')?.actor).toBe('host');
  expect(fs.readFileSync(path.join(projectDir, 'tests', 'e2e', 'C-0003.spec.ts'), 'utf8')).toContain('api.restart()');
  const testsCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectDir, encoding: 'utf8' }).trim();

  // refactor: tests stay green and untouched
  await say(page, 'Refactor the UI into a card component');
  await expect(page.getByRole('region', { name: 'Conversation' }).getByText('I split the page into two cards')).toBeVisible();
  await expect(phase(page)).toContainText('Ready');
  await expect(results.getByText('passed')).toHaveCount(2);
  expect(execFileSync('git', ['diff', testsCommit, 'HEAD', '--', 'tests/'], { cwd: projectDir, encoding: 'utf8' })).toBe('');

  // rename: one locator breaks and is repaired
  await say(page, "Rename the input label to 'Add a todo'");
  await expect(page.getByRole('button', { name: 'Accept repair C-0001' })).toBeVisible();
  await expect(page.getByLabel('Repair diff C-0001')).toContainText("getByLabel('Add a todo')");
  await page.getByRole('button', { name: 'Accept repair C-0001' }).click();
  await expect(phase(page)).toContainText('Waiting for your verdicts');
  await expect(results.getByText('passed')).toHaveCount(2);

  await page.getByRole('button', { name: 'Outdated by my messages C-0004' }).click();
  await expect(phase(page)).toContainText('Ready');
  await expect(page.getByRole('list', { name: 'Checked claims' }).getByText('deprecated')).toBeVisible();
  expect(fs.readFileSync(path.join(projectDir, 'tdd', 'DECISIONS.md'), 'utf8')).toMatch(/Deprecated by newer information[\s\S]*C-0004/);

  // 8. the record
  const types = logTypes();
  for (const t of ['utterance', 'question', 'answer', 'decision', 'build', 'claim', 'verification', 'test_authored', 'test_run', 'test_repair']) {
    expect(types).toContain(t);
  }
  expect(types).not.toContain('guard_revert');
  const gitLog = execFileSync('git', ['log', '--oneline'], { cwd: projectDir, encoding: 'utf8' });
  expect(gitLog).toMatch(/repair: C-0001/);
  expect(gitLog).toMatch(/tests: C-0001 C-0003/);
  expect(execFileSync('git', ['show', '--stat', '--format=', 'HEAD~0'], { cwd: projectDir, encoding: 'utf8' })).not.toContain('app/');
});
