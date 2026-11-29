import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import type { BuilderRunner, RunRequest, RunResult } from './types.ts';

/**
 * Replays scripted turns from server/fixtures/fake-builder/<scenario>/<mode>-<n>/ instead of calling Claude.
 * Each turn directory holds output.json (the structured answer) and optionally files/ (copied into the project).
 * Used by the smoke test so the whole loop runs without spending tokens.
 */
export class FakeRunner implements BuilderRunner {
  async run(req: RunRequest): Promise<RunResult> {
    const started = Date.now();
    const counterFile = path.join(req.projectDir, 'tdd', 'fake-turns.json');
    let counters: Record<string, number> = {};
    try { counters = JSON.parse(fs.readFileSync(counterFile, 'utf8')); } catch { /* first turn */ }
    // A structured-answer recovery call (no tools) does not consume a turn.
    const n = (counters[req.mode] ?? 0) + 1;
    const dir = path.join(config.fixturesDir, config.fakeScenario, `${req.mode}-${n}`);
    const sessionId = req.resumeSessionId ?? req.newSessionId ?? randomUUID();
    const runsDir = path.join(req.projectDir, 'tdd', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });
    fs.writeFileSync(path.join(runsDir, `${req.runId}.ndjson`), JSON.stringify({ host: 'prompt', mode: req.mode, fake: true, prompt: req.prompt }) + '\n');

    await new Promise(r => setTimeout(r, 150));
    if (!fs.existsSync(dir)) {
      req.onProgress('info', `Fake builder: no scripted ${req.mode} turn ${n}; returning an empty answer.`);
      const structured = req.mode === 'build'
        ? { mode: 'built', summary: 'Nothing changed (the fake builder has no more scripted turns).', claims: [], changedFiles: [] }
        : req.mode === 'test-author' ? { tests: [], testidsAdded: [] }
        : req.mode === 'summarize' ? { summary: '' }
        : req.mode === 'setup' ? { summary: 'The fake builder has no scripted setup turn.', manifest: { name: 'none', test: { files: [], command: { cmd: 'node', args: ['${files}'] }, report: { format: 'tap' } }, paths: { app: [], tests: [] } }, changedFiles: [] }
        : { claimId: req.claimIds?.[0] ?? 'C-0001', locatorFile: '', changed: false, explanation: 'no scripted turn',
            cannotRepair: { reason: 'other', detail: 'fake builder has no scripted repair turn' } };
      return { runId: req.runId, status: 'ok', sessionId, costUsd: 0, durationMs: Date.now() - started, structured };
    }
    counters[req.mode] = n;
    fs.writeFileSync(counterFile, JSON.stringify(counters, null, 2));

    const filesDir = path.join(dir, 'files');
    if (fs.existsSync(filesDir)) {
      const wanted = req.claimIds;
      for (const file of walk(filesDir)) {
        const relPath = path.relative(filesDir, file).replace(/\\/g, '/');
        const ids = relPath.match(/C-\d{4,}/g);
        if (wanted && ids && !ids.some(id => wanted.includes(id))) continue;
        const dest = path.join(req.projectDir, relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(file, dest);
        req.onProgress('tool', `Write ${relPath}`);
        await new Promise(r => setTimeout(r, 30));
      }
    }
    const structured = JSON.parse(fs.readFileSync(path.join(dir, 'output.json'), 'utf8'));
    if (req.mode === 'test-author' && req.claimIds && Array.isArray(structured.tests)) {
      structured.tests = structured.tests.filter((t: { claimId: string }) => req.claimIds!.includes(t.claimId));
    }
    req.onProgress('text', `(fake) ${structured.summary ?? structured.explanation ?? `${req.mode} turn ${n}`}`);
    return { runId: req.runId, status: 'ok', sessionId, costUsd: 0, durationMs: Date.now() - started, structured };
  }
}

function* walk(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}
