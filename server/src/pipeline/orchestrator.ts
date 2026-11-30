import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  formatClaimId, PROTECTED_STATUSES,
  type BuildOutput, type Claim, type ClaimId, type ClaimStatus, type LogEvent, type Mode, type SetupOutput, type StackManifest,
  type TestResult, type VerdictKind,
} from '@tdd/shared';
import { config } from '../config.ts';
import type { Project } from '../projects/manager.ts';
import { exec } from '../util/proc.ts';
import { ClaudeRunner } from '../builder/claudeRunner.ts';
import { FakeRunner } from '../builder/fakeRunner.ts';
import { enforceWritePolicy } from '../builder/guard.ts';
import type { BuilderRunner, RunResult } from '../builder/types.ts';
import {
  buildPrompt, compileFixPrompt, interviewAnswersPrompt, INTERRUPTED_PROMPT, manifestProblemsPrompt, parseOutput,
  RECOVER_PROMPT, schemaFor, setupPrompt, stackRejectedPrompt, testAuthorPrompt, testRepairPrompt,
} from '../builder/prompts.ts';
import { observe, runTests, testFiles, withTestInstance } from './testRun.ts';
import { addNpm, addRequirements } from './dependencies.ts';
import { contractHandles, lintClaimTests, unlistedHandles } from './lint.ts';
import { matchAny, policyFrom, setupPolicy, type WritePolicy } from '../../../hooks/rules.mjs';
import { findOnPath, prepare } from '../stack/manifest.ts';
import { hashManifest, missingTools, refreshPath, validateManifest } from '../stack/validate.ts';
import { systemPromptFile } from '../stack/prompt.ts';
import type { StackInstance } from '../runtime/instance.ts';
import type { StackCommand } from '@tdd/shared';

const runner: BuilderRunner = config.fakeBuilder ? new FakeRunner() : new ClaudeRunner();

const TOOLS: Record<Mode, string> = {
  'setup': 'Read,Edit,Write,Glob,Grep',
  'build': 'Read,Edit,Write,Glob,Grep',
  'test-author': 'Read,Edit,Write,Glob,Grep',
  'test-repair': 'Read,Edit,Glob,Grep',
  'summarize': '',
};

export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

interface PendingInterview { runId: string; sessionId: string; cutoff: number }

/**
 * Drives one project through the loop: build → (interview) → compile → verify gate → author tests → idle,
 * plus the post-build regression run and the locator-repair review. One step runs at a time; user input
 * is logged immediately and picked up by the next step.
 */
export class Orchestrator {
  private chain: Promise<void> = Promise.resolve();
  private interview?: PendingInterview;
  /** What Retry does after an error. */
  private retryStep?: () => Promise<void>;

  constructor(private readonly p: Project) {}

  // ---------- public actions (called by routes) ----------

  utterance(text: string, channel: 'text' | 'voice' = 'text') {
    if (!text.trim()) throw new HttpError(400, 'empty message');
    this.p.append({ type: 'utterance', channel, text: text.trim() }, 'user');
    if (this.p.phase === 'error') this.p.setPhase('idle');
    this.kick();
  }

  answers(answers: { questionId: string; text: string }[]) {
    const pending = this.p.state().pendingQuestions;
    if (!pending.length) throw new HttpError(409, 'there are no open questions');
    this.interview ??= this.recoverInterview();
    for (const a of answers) {
      const q = pending.find(x => x.id === a.questionId);
      if (!q || !a.text?.trim()) continue;
      const ev = this.p.append({ type: 'answer', questionId: q.id, question: q.text, text: a.text.trim() }, 'user');
      this.decision(`${q.text} → ${a.text.trim()}`, 'requirement', ev.seq);
    }
    if (this.p.state().pendingQuestions.length) return; // wait for the rest
    const iv = this.interview;
    this.interview = undefined;
    const all = this.p.log.all();
    const lastQuestion = all.findLast(e => e.type === 'question')?.seq ?? 0;
    const qa = all.filter(e => e.type === 'answer' && e.seq > lastQuestion)
      .map(e => (e.type === 'answer' ? { question: e.question, answer: e.text } : { question: '', answer: '' }));
    this.enqueue(() => this.build({ resume: iv, prompt: interviewAnswersPrompt(qa) }));
  }

  /** After a host restart the interview context is rebuilt from the log. */
  private recoverInterview(): PendingInterview {
    const all = this.p.log.all();
    const q = all.findLast(e => e.type === 'question');
    const runId = q && q.type === 'question' ? q.runId : '';
    const started = all.find(e => e.type === 'builder_run' && e.runId === runId && e.status === 'started');
    return { runId, sessionId: this.p.session.data.builderSessionId ?? randomUUID(), cutoff: (started?.seq ?? q?.seq ?? 1) - 1 };
  }

  verify(claimId: string, verdict: VerdictKind, comment?: string) {
    const claim = this.p.state().claims[claimId];
    if (!claim) throw new HttpError(404, `no claim ${claimId}`);
    if (claim.status !== 'proposed') throw new HttpError(409, `${claimId} is already ${claim.status}`);
    if (verdict === 'fails' && !comment?.trim()) throw new HttpError(400, 'say what went wrong when a claim fails');
    if (verdict === 'skipped' && !comment?.trim()) throw new HttpError(400, 'give a reason for skipping');
    const ev = this.p.append({ type: 'verification', claimId, verdict: { verdict, comment: comment?.trim() || undefined, ts: new Date().toISOString() } }, 'user');
    if (verdict === 'works') {
      this.status(claimId, 'confirmed');
      for (const old of claim.supersedes) this.retire(old, claim, ev.seq);
    } else if (verdict === 'fails') {
      this.status(claimId, 'failed', comment);
      this.decision(`Rejected ${claimId} "${claim.text}": ${comment!.trim()}`, 'rejection', ev.seq);
      for (const old of claim.supersedes) this.restore(old, `replacement ${claimId} failed verification`);
    } else if (verdict === 'deprecated') {
      // The user's newer messages make this claim obsolete: no test, no rejection; what it replaced stands
      // until a later build declares a new replacement.
      this.status(claimId, 'deprecated', comment);
      for (const old of claim.supersedes) this.restore(old, `replacement ${claimId} was deprecated by new information`);
    } else {
      this.status(claimId, 'skipped', comment);
      for (const old of claim.supersedes) this.restore(old, `replacement ${claimId} was skipped`);
    }
    this.kick();
  }

  /** You approved the proposed stack: write it, install missing tools and dependencies, start the program. */
  approveStack(hash: string) {
    const prop = this.p.state().stackProposal;
    if (!prop) throw new HttpError(409, 'there is no stack waiting for approval');
    if (prop.hash !== hash || hashManifest(prop.manifest) !== hash) throw new HttpError(409, 'the proposed stack changed; review it again');
    // stack.json first, so nothing can fall back to another stack once the approval is logged
    this.p.applyStack(prop.manifest);
    this.p.append({ type: 'stack_approved', hash }, 'user');
    const m = prop.manifest;
    this.enqueue(async () => {
      this.p.applyStack(m); // again, so what is committed is exactly what you approved
      await this.p.git.commitAll(`iter-0: stack ${m.name}`, { withStack: true });
      await this.finishStack(m);
    });
  }

  /** On load: the stack is approved but a program it needs is missing; install it before anything else runs. */
  finishStackLater() {
    this.enqueue(() => this.finishStack(this.p.stack));
  }

  /** You rejected it: the builder gets your comment in the same conversation. */
  rejectStack(hash: string, comment: string) {
    const prop = this.p.state().stackProposal;
    if (!prop || prop.hash !== hash) throw new HttpError(409, 'there is no such stack waiting for approval');
    if (!comment?.trim()) throw new HttpError(400, 'say what should change');
    const proposed = this.p.log.all().findLast(e => e.type === 'stack_proposed');
    const sessionId = proposed?.type === 'stack_proposed' ? proposed.sessionId : undefined;
    this.p.append({ type: 'stack_rejected', hash, comment: comment.trim() }, 'user');
    this.enqueue(() => this.setup({ comment: comment.trim(), sessionId }));
  }

  revokeDecision(id: string) {
    const d = this.p.state().decisions[id];
    if (!d) throw new HttpError(404, `no decision ${id}`);
    if (d.status === 'revoked') return;
    this.p.append({ type: 'decision', decisionId: id, text: d.text, kind: d.kind, source: { seq: d.sourceSeq }, status: 'revoked' }, 'user');
  }

  acceptRepair(claimId: string) { this.resolveRepair(claimId, true); }
  rejectRepair(claimId: string) { this.resolveRepair(claimId, false); }

  runTestsManually() {
    this.enqueue(async () => {
      await this.suite('manual');
    });
  }

  retry() {
    if (this.p.phase !== 'error') throw new HttpError(409, 'nothing to retry');
    const step = this.retryStep;
    this.retryStep = undefined;
    this.p.setPhase('idle');
    if (step) this.enqueue(step);
    else this.kick();
  }

  // ---------- scheduling ----------

  /** Steps queued or running. Zero means the project is waiting for the user (or idle), never mid-step. */
  private pending = 0;
  get busy() { return this.pending > 0; }

  private enqueue(step: () => Promise<void>) {
    this.pending++;
    this.chain = this.chain.then(async () => {
      try {
        await this.p.started.catch(() => {});
        await step();
        await this.advance();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.p.progress('host', 'error', msg);
        this.p.fail(msg);
        if (!this.retryStep) this.retryStep = () => Promise.resolve();
      } finally {
        this.pending--;
      }
    });
  }

  /** Re-evaluates what to do next. */
  kick() {
    this.enqueue(async () => {});
  }

  /** The state machine: decides the next step from the logged state. */
  private async advance(): Promise<void> {
    for (;;) {
      if (this.p.phase === 'error') return;
      const s = this.p.state();
      if (this.p.needsStack()) {
        if (s.stackProposal) return this.p.setPhase('awaiting_stack_approval', s.stackProposal.manifest.name);
        if (this.p.pendingUtterances().length) { await this.setup({}); continue; }
        return this.p.setPhase('idle');
      }
      if (s.pendingQuestions.length) return this.p.setPhase('interviewing');
      if (s.pendingRepair) return this.p.setPhase('awaiting_repair_review', s.pendingRepair.claimId);
      const claims = Object.values(s.claims);
      const open = claims.filter(c => c.status === 'proposed');
      if (open.length) return this.p.setPhase('verifying', `${open.length} claim${open.length > 1 ? 's' : ''} to check`);
      const untested = claims.filter(c => c.status === 'confirmed' && !c.testFiles.length);
      if (untested.length) { await this.authorTests(untested); continue; }
      if (this.p.pendingUtterances().length) { await this.build({}); continue; }
      return this.p.setPhase('idle');
    }
  }

  // ---------- helpers ----------

  private status(claimId: string, status: ClaimStatus, reason?: string) {
    this.p.append({ type: 'claim_status', claimId: claimId as ClaimId, status, reason });
  }

  private decision(text: string, kind: 'requirement' | 'constraint' | 'rejection' | 'assumption', sourceSeq: number) {
    const n = (this.p.session.data.nextDecision ?? Object.keys(this.p.state().decisions).length + 1);
    this.p.session.update({ nextDecision: n + 1 });
    const id = `D-${String(n).padStart(3, '0')}`;
    this.p.append({ type: 'decision', decisionId: id, text, kind, source: { seq: sourceSeq }, status: 'active' });
    return id;
  }

  /** The replacement for `oldId` was confirmed: remove the old test and record the change. */
  private retire(oldId: string, replacement: Claim, sourceSeq: number) {
    const old = this.p.state().claims[oldId];
    if (!old) return;
    const files = [...old.testFiles];
    for (const f of files) fs.rmSync(path.join(this.p.dir, f), { force: true });
    if (files.length) this.p.append({ type: 'test_removed', claimId: old.id, files, reason: `superseded by ${replacement.id}` });
    if (old.status !== 'superseded') this.status(old.id, 'superseded', `replaced by ${replacement.id}`);
    this.decision(`${old.id} "${old.text}" replaced by ${replacement.id} "${replacement.text}"`, 'requirement', sourceSeq);
    this.enqueue(async () => {
      await this.p.git.commitAll(`supersede: ${old.id} -> ${replacement.id}`);
    });
  }

  /** The replacement was not accepted: the old behaviour stands again. */
  private restore(oldId: string, reason: string) {
    const old = this.p.state().claims[oldId];
    if (!old || old.status !== 'superseded') return;
    this.status(old.id, old.testFiles.length ? 'tested' : 'confirmed', reason);
  }

  private async runBuilder(mode: Mode, runId: string, prompt: string, opts: { resume?: string; newSession?: string; claimIds?: string[]; tools?: string; timeoutMs?: number }): Promise<RunResult> {
    this.p.append({ type: 'builder_run', runId, mode, status: 'started', sessionId: opts.resume ?? opts.newSession }, 'builder');
    const res = await runner.run({
      runId,
      mode,
      projectDir: this.p.dir,
      prompt,
      schema: schemaFor(mode),
      resumeSessionId: opts.resume,
      newSessionId: opts.newSession,
      tools: opts.tools ?? TOOLS[mode],
      policy: this.policy(mode),
      systemPromptFile: mode === 'setup' || mode === 'summarize' ? undefined : systemPromptFile(mode, this.p.stack, this.p.dir),
      timeoutMs: opts.timeoutMs ?? (mode === 'build' || mode === 'setup' ? config.timeouts.buildMs : config.timeouts.testAuthorMs),
      claimIds: opts.claimIds,
      onProgress: (type, text) => this.p.progress(runId, type, text),
    });
    this.p.append({
      type: 'builder_run', runId, mode, sessionId: res.sessionId, status: res.status,
      durationMs: res.durationMs, costUsd: res.costUsd, error: res.error,
    }, 'builder');
    return res;
  }

  /** Runs the builder and makes sure a schema-valid answer comes back (interrupt and missing-answer recovery). */
  private async runStructured<M extends Mode>(mode: M, prompt: string, opts: { resume?: string; newSession?: string; claimIds?: string[] }) {
    let runId = `${mode}-${Date.now().toString(36)}`;
    let res = await this.runBuilder(mode, runId, prompt, opts);
    if (res.status === 'timeout' && res.sessionId) {
      runId = `${runId}-resume`;
      res = await this.runBuilder(mode, runId, INTERRUPTED_PROMPT, { ...opts, resume: res.sessionId, newSession: undefined });
    }
    if (res.status !== 'ok') throw new Error(`Builder ${mode} run ${res.status}: ${res.error ?? 'no details'}`);
    let parsed = parseOutput(mode, res.structured);
    if (!parsed.success && res.sessionId) {
      this.p.progress(runId, 'info', 'The answer was not in the expected shape; asking the builder for it again.');
      const again = await this.runBuilder(mode, `${runId}-recover`, RECOVER_PROMPT, { resume: res.sessionId, tools: '' });
      if (again.status === 'ok') {
        parsed = parseOutput(mode, again.structured);
        if (parsed.success) this.p.append({ type: 'builder_run', runId: `${runId}-recover`, mode, sessionId: again.sessionId, status: 'recovered' }, 'builder');
      }
    }
    if (!parsed.success) {
      throw new Error(`The builder did not return a valid structured answer.\n${(res.resultText ?? '').slice(0, 1500)}`);
    }
    return { runId, res, output: parsed.data };
  }

  /** Which files a run may write: anything but the host's files in setup, else what the stack allows. */
  private policy(mode: Mode): WritePolicy {
    if (mode === 'setup') return setupPolicy();
    const policy = policyFrom(this.p.stack.paths);
    // The host edits the package list itself (addDependencies); the guard must not revert that.
    const dep = this.p.stack.dependencies?.file;
    return dep ? { ...policy, hostManaged: [...policy.hostManaged, dep] } : policy;
  }

  private async guard(mode: Mode, runId: string) {
    const reverted = await enforceWritePolicy(this.p.git, this.p.dir, mode, this.policy(mode));
    if (reverted.length) {
      this.p.append({ type: 'guard_revert', runId, paths: reverted });
      this.p.progress(runId, 'hook', `Reverted changes to: ${reverted.join(', ')}`);
    }
  }

  private nextClaimId(): number {
    const known = Object.keys(this.p.state().claims).map(id => Number(id.slice(2)));
    return Math.max(this.p.session.data.nextClaim ?? 1, ...known.map(n => n + 1), 1);
  }

  /** Everything the builder has not seen yet, in plain lines. */
  private sinceLastBuild(from: number, to: number): string[] {
    const s = this.p.state();
    const lines: string[] = [];
    for (const e of this.p.log.all()) {
      if (e.seq <= from || e.seq > to) continue;
      switch (e.type) {
        case 'utterance': lines.push(`User said: "${e.text}"`); break;
        case 'answer': lines.push(`User answered "${e.question}": ${e.text}`); break;
        case 'verification': {
          const c = s.claims[e.claimId];
          if (e.verdict.verdict === 'fails') lines.push(`User says ${e.claimId} does NOT work ("${c?.text}"): ${e.verdict.comment}`);
          else if (e.verdict.verdict === 'skipped') lines.push(`User skipped ${e.claimId}: ${e.verdict.comment}`);
          else if (e.verdict.verdict === 'deprecated') lines.push(`User marked ${e.claimId} ("${c?.text}") as deprecated by newer information in the chat${e.verdict.comment ? `: ${e.verdict.comment}` : ''}. Do not preserve it; follow the user's messages instead.`);
          else lines.push(`User confirmed ${e.claimId}.`);
          break;
        }
        case 'claim_status':
          if (e.status === 'regressed' || e.status === 'broken') {
            lines.push(`REGRESSION: ${e.claimId} ("${s.claims[e.claimId]?.text}") no longer works${e.reason ? ` (${e.reason})` : ''}. Restore it, or declare it in supersedes if the user asked for the change.`);
          }
          break;
        case 'guard_revert': lines.push(`The host reverted your edits to files you may not change: ${e.paths.join(', ')}`); break;
        case 'decision':
          if (e.status === 'revoked') lines.push(`User revoked decision ${e.decisionId}: "${e.text}". Do not rely on it any more.`);
          break;
        case 'test_run': {
          const failed = e.results.filter(r => r.status === 'failed');
          if (failed.length) lines.push(`Failing tests: ${failed.map(f => f.title).join('; ')}`);
          break;
        }
      }
    }
    return lines;
  }

  // ---------- stack setup ----------

  /** The builder chooses the stack, writes the skeleton and proposes a manifest for you to approve. */
  private async setup(opts: { comment?: string; sessionId?: string }) {
    const p = this.p;
    p.setPhase('setting_up', opts.comment ? 'Revising the stack' : 'Choosing the stack');
    this.retryStep = () => this.setup(opts);
    let sessionArgs: { resume?: string; newSession?: string };
    let prompt: string;
    if (opts.comment && opts.sessionId) {
      sessionArgs = { resume: opts.sessionId };
      prompt = stackRejectedPrompt(opts.comment);
    } else {
      sessionArgs = { newSession: randomUUID() };
      const messages = this.sinceLastBuild(0, p.log.nextSeq - 1);
      if (opts.comment) messages.push(`User rejected an earlier stack proposal: ${opts.comment}`);
      prompt = setupPrompt({ project: p.name, messages, importedFrom: p.state().importedFrom });
    }
    let run = await this.runStructured('setup', prompt, sessionArgs);
    await this.guard('setup', run.runId);
    let output = run.output as SetupOutput;
    for (let round = 0; ; round++) {
      const problems = validateManifest(output.manifest);
      if (!problems.length) break;
      const session = run.res.sessionId;
      if (round >= 2 || !session) throw new Error(`The proposed stack still has problems:\n${problems.map(x => `- ${x}`).join('\n')}`);
      p.progress(run.runId, 'info', `The manifest has problems; asking the builder to fix them:\n${problems.join('\n')}`);
      run = await this.runStructured('setup', manifestProblemsPrompt(problems), { resume: session });
      await this.guard('setup', run.runId);
      output = run.output as SetupOutput;
    }
    refreshPath();
    const m = output.manifest;
    p.append({
      type: 'stack_proposed', runId: run.runId, sessionId: run.res.sessionId ?? sessionArgs.resume ?? sessionArgs.newSession,
      summary: output.summary, manifest: m, hash: hashManifest(m), missing: missingTools(m),
    }, 'builder');
    this.retryStep = undefined;
  }

  /** After approval: install missing tools, then the stack's dependencies, then start the program. */
  private async finishStack(m: StackManifest) {
    const p = this.p;
    this.retryStep = () => this.finishStack(m);
    refreshPath();
    for (const tool of missingTools(m)) {
      const install = m.requires.find(r => r.cmd === tool.cmd)?.install;
      if (!install) continue;
      p.setPhase('starting', `Installing ${tool.cmd}`);
      let ok = false;
      let detail = '';
      try {
        const cmd = prepare(install, p.dir, { ports: {}, instance: 'live' });
        p.progress('setup', 'info', `${cmd.label} …`);
        const r = await exec(cmd.file, cmd.args, {
          cwd: cmd.cwd, env: cmd.env, windowsVerbatimArguments: cmd.verbatim, timeoutMs: install.timeoutMs ?? 30 * 60_000,
          onLine: (line) => { if (line.trim()) p.progress('setup', 'info', line); },
        });
        ok = r.code === 0 && !r.timedOut;
        detail = r.timedOut ? 'timed out' : (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' ');
      } catch (err) {
        detail = err instanceof Error ? err.message : String(err);
      }
      // what counts is whether the program is there now, not the installer's exit code: winget, for one, exits
      // non-zero when the package is already installed and has no upgrade
      refreshPath();
      const found = findOnPath(tool.cmd);
      if (found) { ok = true; detail = found; }
      p.append({ type: 'tool_install', cmd: tool.cmd, ok, detail: detail.slice(0, 500) });
    }
    // an installer's exit code is not proof: look the programs up again on the refreshed PATH
    refreshPath();
    const still = missingTools(m);
    if (still.length) {
      throw new Error(`Not found on PATH: ${still.map(t => t.cmd).join(', ')}. Install ${still.length > 1 ? 'them' : 'it'} yourself if needed (or finish the installer), then press Retry to check again.`);
    }
    if (m.install.steps.length || m.install.once.length) {
      p.setPhase('starting', 'Installing dependencies');
      p.ready = p.install('setup');
      await p.ready;
      await p.git.commitAll('iter-0: install dependencies');
    }
    p.setPhase('starting', 'Starting the program');
    p.started = p.startLive();
    await p.started;
    this.retryStep = undefined;
  }

  // ---------- build ----------

  private async build(opts: { resume?: PendingInterview; prompt?: string }) {
    const p = this.p;
    let cutoff: number;
    let sessionArgs: { resume?: string; newSession?: string };
    let prompt: string;
    if (opts.resume) {
      cutoff = opts.resume.cutoff;
      sessionArgs = { resume: opts.resume.sessionId };
      prompt = opts.prompt!;
    } else {
      cutoff = p.log.nextSeq - 1;
      // A retried build keeps its iteration number.
      const lastBuild = p.log.all().findLast(e => e.type === 'build');
      p.session.update({ iteration: (lastBuild?.iteration ?? 0) + 1 });
      const sess = p.session.data;
      const fresh = !sess.builderSessionId || sess.builderSessionIterations >= config.sessionRotateAfter || sess.model !== config.model;
      if (fresh) {
        const id = randomUUID();
        p.session.update({ builderSessionId: id, builderSessionIterations: 0, model: config.model });
        sessionArgs = { newSession: id };
      } else {
        sessionArgs = { resume: sess.builderSessionId };
      }
      prompt = buildPrompt({
        project: p.name,
        iteration: p.iteration,
        decisionsMd: p.decisionsMarkdown(),
        sinceLastBuild: this.sinceLastBuild(p.lastBuildInputSeq(), cutoff),
        freshSession: fresh,
        files: fresh ? await p.git.lsFiles() : undefined,
        nextClaimId: formatClaimId(this.nextClaimId()),
      });
    }
    p.buildCutoff = cutoff;
    p.setPhase('building', `Iteration ${p.iteration}`);
    this.retryStep = () => this.build(opts);

    let run;
    try {
      run = await this.runStructured('build', prompt, sessionArgs);
    } catch (err) {
      p.buildCutoff = 0;
      // A broken resume (lost session) gets a fresh conversation next time.
      if (sessionArgs.resume) p.session.update({ builderSessionIterations: config.sessionRotateAfter });
      throw err;
    }
    const sessionId = run.res.sessionId ?? sessionArgs.resume ?? sessionArgs.newSession!;
    p.session.update({ builderSessionId: sessionId });
    await this.guard('build', run.runId);
    let output = run.output as BuildOutput;

    if (output.mode === 'interview' && output.questions?.length) {
      p.append({ type: 'question', runId: run.runId, questions: output.questions }, 'builder');
      this.interview = { runId: run.runId, sessionId, cutoff };
      this.retryStep = undefined;
      return;
    }

    // dependencies + compile loop
    p.setPhase('compiling', 'Installing and checking');
    if (output.dependencies?.length) await this.addDependencies(output.dependencies, run.runId);
    let attempts = 0;
    for (;;) {
      const errors = await this.check(p.stack.check);
      if (!errors) break;
      if (attempts >= 2) {
        p.append({ type: 'compile_errors', runId: run.runId, errors: errors.slice(0, 8000) });
        p.progress(run.runId, 'error', 'Still does not compile after two fixes; showing the prototype anyway.');
        break;
      }
      attempts++;
      p.append({ type: 'compile_errors', runId: run.runId, errors: errors.slice(0, 8000) });
      p.setPhase('building', `Fixing compile errors (attempt ${attempts})`);
      const fix = await this.runStructured('build', compileFixPrompt(errors, p.stack.checkName), { resume: sessionId });
      await this.guard('build', fix.runId);
      const fixed = fix.output as BuildOutput;
      if (fixed.mode === 'built') {
        output = { ...output, ...fixed, claims: fixed.claims?.length ? fixed.claims : output.claims };
        if (fixed.dependencies?.length) await this.addDependencies(fixed.dependencies, fix.runId);
      }
      p.setPhase('compiling', 'Checking');
    }

    // commit and log
    const commit = (await p.git.commitAll(`iter-${p.iteration}: ${output.summary.split('\n')[0].slice(0, 72)}`)) ?? (await p.git.head()) ?? '';
    const buildEv = p.append({
      type: 'build', runId: run.runId, summary: output.summary, changedFiles: output.changedFiles,
      commit, compileFixAttempts: attempts, inputSeq: cutoff,
    }, 'builder');
    p.buildCutoff = 0;
    p.session.update({ builderSessionIterations: (p.session.data.builderSessionIterations ?? 0) + 1, lastCommit: commit });

    let n = this.nextClaimId();
    const existing = p.state().claims;
    for (const c of output.claims ?? []) {
      const id = formatClaimId(n++);
      const supersedes = (c.supersedes ?? []).filter(s => existing[s] && PROTECTED_STATUSES.includes(existing[s].status));
      p.append({
        type: 'claim',
        claim: {
          id, iteration: p.iteration, text: c.text,
          verifyHow: p.stack.verifySteps[c.evidence] ? [...c.verifyHow, p.stack.verifySteps[c.evidence]] : c.verifyHow,
          evidence: c.evidence, apiLogFilter: c.apiLogFilter, supersedes,
        },
      }, 'builder');
    }
    p.session.update({ nextClaim: n });
    for (const d of output.decisions ?? []) this.decision(d.text, d.kind, buildEv.seq);
    this.retryStep = undefined;

    // restart the live prototype on the new code
    p.setPhase('starting', 'Restarting the prototype');
    await p.startLive();

    await this.afterBuildRegression();
  }

  private async addDependencies(deps: NonNullable<BuildOutput['dependencies']>, runId: string) {
    const dep = this.p.stack.dependencies;
    if (!dep) {
      this.p.progress(runId, 'info', `Ignoring package requests (${deps.map(d => d.name).join(', ')}): this stack has no package list the host manages.`);
      return;
    }
    const file = path.join(this.p.dir, dep.file);
    const added = dep.format === 'requirements' ? addRequirements(file, deps) : addNpm(file, deps);
    if (!added.length) {
      this.p.progress(runId, 'info', `Packages already listed in ${dep.file}: ${deps.map(d => d.name).join(', ')}`);
      return;
    }
    this.p.progress(runId, 'info', `Adding packages to ${dep.file}: ${added.join(', ')}`);
    await this.p.install(runId);
  }

  /** Runs the stack's check commands; returns their combined output when any of them fails. */
  private async check(commands: StackCommand[]): Promise<string | undefined> {
    const outputs: string[] = [];
    const ports = await this.p.instancePorts();
    for (const c of commands) {
      const cmd = prepare(c, this.p.dir, { ports: ports.live, instance: 'live' });
      const r = await exec(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, windowsVerbatimArguments: cmd.verbatim, timeoutMs: c.timeoutMs ?? 180_000 });
      if (r.timedOut) outputs.push(`# ${cmd.label}\ntimed out`);
      else if (r.code !== 0) outputs.push(`# ${cmd.label}\n${(r.stdout + r.stderr).trim()}`);
    }
    return outputs.length ? outputs.join('\n\n') : undefined;
  }

  // ---------- tests ----------

  private async suite(trigger: 'after_build' | 'manual' | 'after_repair'): Promise<TestResult[]> {
    const specs = testFiles(this.p.dir, this.p.stack);
    if (!specs.length) return [];
    this.p.setPhase('running_tests', `Running ${specs.length} test file${specs.length > 1 ? 's' : ''}`);
    const runId = `tests-${Date.now().toString(36)}`;
    // name every file: a runner given no files may run none (it is not always one that discovers them)
    const run = await withTestInstance(this.p, inst => runTests(this.p, inst, specs, l => this.p.progress(runId, 'info', l)));
    this.p.append({ type: 'test_run', runId, trigger, results: run.results, error: run.error });
    if (!run.error) this.recoverUnwritten(run.results);
    return run.results;
  }

  /**
   * A test that failed when it was written can pass later, typically once a build gave the test port what it
   * lacked. A full-suite run where every result of such a claim passed makes it tested; one where some still
   * fail keeps the status, with the first failing title as the reason.
   */
  private recoverUnwritten(results: TestResult[]) {
    for (const c of Object.values(this.p.state().claims)) {
      if (c.status !== 'test_failed_at_authoring' || !c.testFiles.length) continue;
      const mine = results.filter(r => r.claimId === c.id);
      if (!mine.length) continue;
      const notPassed = mine.find(r => r.status !== 'passed');
      if (!notPassed) this.status(c.id, 'tested', 'its test passes now');
      else {
        const reason = `still ${notPassed.status}: ${notPassed.title}`;
        if (c.statusReason !== reason) this.status(c.id, 'test_failed_at_authoring', reason);
      }
    }
  }

  /**
   * You asked for these claims' tests to be written again: remove the tests that never passed and put the
   * claims back to confirmed, so the next step writes new ones against the program as it is now.
   */
  rewriteTests(claimIds: string[]) {
    const claims = this.p.state().claims;
    const stuck = claimIds.map(id => claims[id]).filter((c): c is Claim => Boolean(c));
    if (!stuck.length || stuck.length !== claimIds.length) throw new HttpError(404, 'no such claim');
    const wrong = stuck.filter(c => c.status !== 'test_failed_at_authoring');
    if (wrong.length) throw new HttpError(409, `only a test that could not be written can be written again (${wrong.map(c => c.id).join(', ')})`);
    this.enqueue(async () => {
      for (const c of stuck) {
        const files = c.testFiles.filter(f => fs.existsSync(path.join(this.p.dir, f)));
        for (const f of files) fs.rmSync(path.join(this.p.dir, f), { force: true });
        if (c.testFiles.length) this.p.append({ type: 'test_removed', claimId: c.id, files: c.testFiles, reason: 'you asked for the test to be written again' });
        this.status(c.id, 'confirmed', 'you asked for the test to be written again');
      }
      await this.p.git.commitAll(`tests: remove ${stuck.map(c => c.id).join(' ')} to write them again`);
      // advance() now finds them confirmed without tests and writes them in one test-author run
    });
  }

  /** After a build: run the existing suite and sort every failure into superseded, repairable or regressed. */
  private async afterBuildRegression() {
    const results = await this.suite('after_build');
    const failing = new Map<ClaimId, TestResult>();
    for (const r of results) if (r.status === 'failed' && r.claimId && !failing.has(r.claimId)) failing.set(r.claimId, r);
    if (!failing.size) return;

    const s = this.p.state();
    const supersededBy = new Map<string, string>();
    for (const c of Object.values(s.claims)) if (c.status === 'proposed') for (const old of c.supersedes) supersededBy.set(old, c.id);

    const toRepair: [Claim, TestResult][] = [];
    for (const [id, r] of failing) {
      const claim = s.claims[id];
      if (!claim || !['tested', 'confirmed'].includes(claim.status)) continue;
      if (supersededBy.has(id)) this.status(id, 'superseded', `changed on purpose; replacement ${supersededBy.get(id)} awaits your verdict`);
      else toRepair.push([claim, r]);
    }
    if (!toRepair.length) return;

    this.p.setPhase('repairing', toRepair.map(([c]) => c.id).join(', '));
    await withTestInstance(this.p, async (inst) => {
      for (const [claim, result] of toRepair) await this.repairOne(claim, result, inst);
    });
  }

  private async repairOne(claim: Claim, result: TestResult, inst: StackInstance | undefined) {
    const stack = this.p.stack;
    const repairable = (f: string) => matchAny(f, stack.paths.locators);
    const specFile = claim.testFiles.find(f => matchAny(f, stack.test.files)) ?? result.file;
    const locatorFile = claim.testFiles.find(repairable)
      ?? (stack.paths.locatorFile ? stack.paths.locatorFile.split('${claimId}').join(claim.id) : undefined);
    if (!locatorFile) {
      this.status(claim.id, 'regressed', 'the test fails and this stack has no locator files to repair');
      return;
    }
    const read = (rel: string) => { try { return fs.readFileSync(path.join(this.p.dir, rel), 'utf8'); } catch { return ''; } };
    const snapshot = (await observe(this.p, inst))?.text ?? '';
    const prompt = testRepairPrompt({
      claim, title: result.title, error: result.error ?? '', locatorFile, locatorSource: read(locatorFile),
      specFile, specSource: read(specFile), ariaSnapshot: snapshot,
    });
    let run;
    try {
      run = await this.runStructured('test-repair', prompt, { newSession: randomUUID(), claimIds: [claim.id] });
    } catch (err) {
      await this.guard('test-repair', 'repair');
      await this.p.git.revert([locatorFile]);
      this.status(claim.id, 'regressed', `repair run failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    await this.guard('test-repair', run.runId);
    const out = run.output as { changed: boolean; explanation: string; cannotRepair?: { reason: string; detail: string } };
    const changed = (await this.p.git.changedPaths()).filter(repairable);
    if (out.cannotRepair || !out.changed || !changed.length) {
      await this.p.git.revert(changed);
      this.status(claim.id, 'regressed', out.cannotRepair ? `${out.cannotRepair.reason}: ${out.cannotRepair.detail}` : 'the test fails and no locator change fixes it');
      return;
    }
    // a repair may not edit the contract, so it may only switch to handles already listed there
    const handles = contractHandles(this.p.dir, stack);
    const unlisted = changed.flatMap(f => unlistedHandles(stack, handles, f, read(f)));
    if (unlisted.length) {
      await this.p.git.revert(changed);
      this.status(claim.id, 'regressed', `the locator repair uses handles that are not in the contract: ${unlisted.join('; ')}`);
      return;
    }
    const rerun = await runTests(this.p, inst, [specFile]);
    const green = rerun.results.length > 0 && rerun.results.every(r => r.status === 'passed');
    if (!green) {
      await this.p.git.revert(changed);
      this.status(claim.id, 'regressed', 'the locator repair did not make the test pass');
      return;
    }
    const diff = await this.p.git.diff(changed);
    this.p.append({ type: 'test_repair', runId: run.runId, claimId: claim.id, files: changed, diff, explanation: out.explanation }, 'builder');
  }

  private resolveRepair(claimId: string, accept: boolean) {
    const pending = this.p.state().pendingRepair;
    if (!pending || pending.claimId !== claimId) throw new HttpError(409, `no repair waiting for ${claimId}`);
    this.enqueue(async () => {
      if (accept) {
        await this.p.git.commitAll(`repair: ${claimId} locators`);
      } else {
        await this.p.git.revert(pending.files);
      }
      this.p.append({ type: 'test_repair', runId: pending.runId, claimId: pending.claimId, files: pending.files, diff: pending.diff, accepted: accept }, 'user');
      if (!accept) this.status(claimId, 'broken', 'you rejected the locator repair');
      if (!this.p.state().pendingRepair) await this.suite('after_repair');
    });
  }

  // ---------- test authoring ----------

  private async authorTests(claims: Claim[]) {
    const p = this.p;
    const ids = claims.map(c => c.id);
    p.setPhase('authoring_tests', ids.join(', '));
    this.retryStep = () => this.authorTests(claims);
    const apiLog: Record<string, ReturnType<typeof p.apiLog.since>> = {};
    for (const c of claims) if (c.apiLogFilter) apiLog[c.id] = p.apiLog.matching(c.apiLogFilter);

    await withTestInstance(p, async (inst) => {
      const snapshot = (await observe(p, inst))?.text ?? '';
      const testids = p.stack.paths.contracts.map(f => {
        try { return fs.readFileSync(path.join(p.dir, f), 'utf8'); } catch { return ''; }
      }).filter(Boolean).join('\n') || '{}';
      const prompt = testAuthorPrompt({ claims, apiLog, ariaSnapshot: snapshot, testids, existingTests: testFiles(p.dir, p.stack) });
      const run = await this.runStructured('test-author', prompt, { newSession: randomUUID(), claimIds: ids });
      await this.guard('test-author', run.runId);
      let out = run.output as { tests: { claimId: string; specFile: string; locatorFile?: string; kind: string }[] };
      const session = run.res.sessionId;
      // Per claim, every file an answer in this step named; files the final answer replaced are removed before the commit.
      const answered = new Map<string, Set<string>>();
      const filesOf = (t: (typeof out)['tests'][number]) => [t.specFile, ...(t.locatorFile ? [t.locatorFile] : [])];
      const named = (o: typeof out) => {
        for (const t of o.tests) {
          const s = answered.get(t.claimId) ?? new Set<string>();
          filesOf(t).forEach(f => s.add(f));
          answered.set(t.claimId, s);
        }
      };
      named(out);

      // lint, with one round of feedback
      const lint = () => out.tests.flatMap(t => {
        const c = claims.find(x => x.id === t.claimId);
        return c ? lintClaimTests(p.dir, p.stack, c, t.specFile, t.locatorFile) : [];
      });
      let problems = [...lint(), ...(await this.typecheckTests())];
      if (problems.length && session) {
        p.progress(run.runId, 'info', `Test rules violated; asking for a fix:\n${problems.join('\n')}`);
        const fix = await this.runStructured('test-author', `The host checked your tests and found problems. Fix them and return the structured answer again.\n\n${problems.map(x => `- ${x}`).join('\n')}`, { resume: session, claimIds: ids });
        await this.guard('test-author', fix.runId);
        out = fix.output as typeof out;
        named(out);
        problems = [...lint(), ...(await this.typecheckTests())];
      }

      p.setPhase('running_tests', 'Running the new tests');
      const specs = out.tests.map(t => t.specFile).filter(f => fs.existsSync(path.join(p.dir, f)));
      let results = specs.length ? (await runTests(p, inst, specs, l => p.progress(run.runId, 'info', l))).results : [];
      const failedIds = (rs: TestResult[]) => ids.filter(id => {
        const mine = rs.filter(r => r.claimId === id);
        return !mine.length || mine.some(r => r.status !== 'passed');
      });

      // one retry for failing fresh tests
      if (failedIds(results).length && session && specs.length) {
        const failures = results.filter(r => r.status !== 'passed').map(r => `${r.title}\n${r.error ?? ''}`).join('\n\n');
        const missing = failedIds(results).filter(id => !results.some(r => r.claimId === id));
        const retry = await this.runStructured('test-author', [
          'Some of your new tests fail against the running prototype. The user confirmed these behaviours by hand,',
          'so the tests are probably wrong. Fix the tests (not the assertions\' meaning) and return the structured answer.',
          missing.length ? `No test result at all for: ${missing.join(', ')} (check the title starts with the claim id).` : '',
          '', '```', failures.slice(0, 8000), '```',
        ].join('\n'), { resume: session, claimIds: ids });
        await this.guard('test-author', retry.runId);
        out = retry.output as typeof out;
        named(out);
        const specs2 = out.tests.map(t => t.specFile).filter(f => fs.existsSync(path.join(p.dir, f)));
        results = specs2.length ? (await runTests(p, inst, specs2)).results : [];
      }

      p.append({ type: 'test_run', runId: run.runId, trigger: 'after_authoring', results });
      // A rename in a fix round leaves the old file behind (test authors can't delete): drop the files an earlier
      // answer gave a claim that the final answer no longer gives it. Claims the final answer leaves out keep their files. revert removes a new file and
      // restores one that was already committed.
      const dropped = out.tests.flatMap(t => {
        const kept = new Set(filesOf(t));
        return [...(answered.get(t.claimId) ?? [])].filter(f => !kept.has(f) && fs.existsSync(path.join(p.dir, f)));
      });
      if (dropped.length) await p.git.revert(dropped);
      const failed = new Set(failedIds(results));
      const commit = (await p.git.commitAll(`tests: ${ids.join(' ')}`)) ?? (await p.git.head()) ?? '';
      for (const c of claims) {
        const t = out.tests.find(x => x.claimId === c.id);
        const files = t ? [t.specFile, ...(t.locatorFile ? [t.locatorFile] : [])].filter(f => fs.existsSync(path.join(p.dir, f))) : [];
        if (files.length) p.append({ type: 'test_authored', runId: run.runId, claimId: c.id, files, commit }, 'builder');
        if (failed.has(c.id) || !files.length) {
          this.status(c.id, 'test_failed_at_authoring', files.length ? 'the new test did not pass' : 'no test was written');
        } else {
          this.status(c.id, 'tested');
        }
      }
    });
    this.retryStep = undefined;
  }

  private async typecheckTests(): Promise<string[]> {
    const out = await this.check(this.p.stack.checkTests);
    return out ? [`${this.p.stack.checkName} reported errors in the tests:\n${out.slice(0, 4000)}`] : [];
  }
}

const orchestrators = new Map<string, Orchestrator>();

/** Names of projects whose orchestrator is in the middle of a step. */
export function busyProjectNames(): string[] {
  return [...orchestrators.entries()].filter(([, o]) => o.busy).map(([name]) => name);
}

/** Drops a project's orchestrator (its project is being deleted). */
export function forgetOrchestrator(name: string) {
  orchestrators.delete(name);
}

export function orchestratorFor(p: Project, opts: { finishStack?: boolean } = {}): Orchestrator {
  let o = orchestrators.get(p.name);
  if (!o) {
    o = new Orchestrator(p);
    orchestrators.set(p.name, o);
    // pick up where the project left off once its servers are up (after finishing the stack, if asked)
    if (opts.finishStack) o.finishStackLater();
    else o.kick();
  }
  return o;
}

export type { LogEvent };
