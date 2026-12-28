import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  formatClaimId, PROTECTED_STATUSES,
  type BuildOutput, type Claim, type ClaimId, type ClaimStatus, type Interview, type InterviewOutput, type LogEvent, type Mode, type TestResult, type VerdictKind,
} from '@tdd/shared';
import { config } from '../config.ts';
import type { Project } from '../projects/manager.ts';
import { briefText } from '../projects/brief.ts';
import { exec } from '../util/proc.ts';
import { ClaudeRunner } from '../builder/claudeRunner.ts';
import { FakeRunner } from '../builder/fakeRunner.ts';
import { enforceWritePolicy } from '../builder/guard.ts';
import type { BuilderRunner, RunResult } from '../builder/types.ts';
import {
  buildPrompt, compileFixPrompt, interviewAnswersPrompt, interviewPrompt, INTERRUPTED_PROMPT, parseOutput, RECOVER_PROMPT,
  schemaFor, testAuthorPrompt, testRepairPrompt,
} from '../builder/prompts.ts';
import { ariaSnapshot, runPlaywright, specFiles, withTestInstance } from './tests.ts';
import { lintClaimTests } from './lint.ts';
import { checkApiLog } from './apiCheck.ts';

const runner: BuilderRunner = config.fakeBuilder ? new FakeRunner() : new ClaudeRunner();

const TOOLS: Record<Mode, string> = {
  'build': 'Read,Edit,Write,Glob,Grep',
  'test-author': 'Read,Edit,Write,Glob,Grep',
  'test-repair': 'Read,Edit,Glob,Grep',
  'summarize': '',
  'interview': 'Read,Glob,Grep',
};

/** After this many answers the interviewer has to write the brief. */
const MAX_INTERVIEW_QUESTIONS = 12;

const PERSIST_STEP = 'Click "Restart API", then "Reload prototype"; it is still there.';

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

  // ---------- interview before building ----------

  private openInterview(waitingFor?: Interview['waitingFor']): Interview {
    const iv = this.p.state().interview;
    if (!iv) throw new HttpError(409, 'there is no interview in progress');
    if (waitingFor && iv.waitingFor !== waitingFor) throw new HttpError(409, 'the interview has moved on');
    return iv;
  }

  startInterview(topic: string, channel: 'text' | 'voice' = 'text') {
    if (!topic.trim()) throw new HttpError(400, 'say what the interview is about');
    if (this.p.state().interview) throw new HttpError(409, 'an interview is already in progress');
    this.p.append({ type: 'interview_started', topic: topic.trim(), channel }, 'user');
    if (this.p.phase === 'error') this.p.setPhase('idle');
    this.kick();
  }

  answerInterview(questionId: string, text: string, delegate: boolean) {
    const { question } = this.openInterview('answer');
    if (!question || question.id !== questionId) throw new HttpError(409, 'the interview has moved on');
    if (!delegate && !text.trim()) throw new HttpError(400, 'empty answer');
    this.p.append({
      type: 'interview_answer', questionId, question: question.text,
      text: delegate ? 'You decide' : text.trim(), delegated: delegate || undefined,
    }, 'user');
    this.kick();
  }

  enoughQuestions() {
    this.openInterview('answer');
    this.p.append({ type: 'interview_enough' }, 'user');
    this.kick();
  }

  reviseBrief(text: string) {
    this.openInterview('approval');
    if (!text.trim()) throw new HttpError(400, 'say what to change');
    this.p.append({ type: 'interview_feedback', text: text.trim() }, 'user');
    this.kick();
  }

  /** The approved brief becomes an ordinary request, so building it works like building any message. */
  approveBrief() {
    const { brief, answers } = this.openInterview('approval');
    const ended = this.p.append({ type: 'interview_ended', outcome: 'approved' }, 'user');
    for (const a of answers) if (!a.delegated) this.decision(`${a.question} → ${a.text}`, 'requirement', ended.seq);
    // Changes to the brief come after the answers and say so, because they may overrule one.
    const all = this.p.log.all();
    const from = all.findLast(e => e.type === 'interview_started')?.seq ?? 0;
    for (const e of all) if (e.type === 'interview_feedback' && e.seq > from) this.decision(`Changed in the brief (overrules earlier answers): ${e.text}`, 'requirement', e.seq);
    for (const a of brief!.assumptions) this.decision(a, 'assumption', ended.seq);
    this.utterance(`Build this brief:\n\n${briefText(brief!)}`);
  }

  cancelInterview() {
    this.openInterview();
    this.p.append({ type: 'interview_ended', outcome: 'cancelled' }, 'user');
    if (this.p.phase === 'error' && this.p.state().failedPhase === 'interviewer_thinking') this.p.setPhase('idle');
    this.kick();
  }

  /** One turn of the interviewer: the next question, or the brief. */
  private async interviewTurn(iv: Interview) {
    const p = this.p;
    const started = p.log.all().findLast(e => e.type === 'interview_started')?.seq;
    const briefNow = iv.enough || !!iv.brief || iv.answers.length >= MAX_INTERVIEW_QUESTIONS;
    p.setPhase('interviewer_thinking');
    const resume = this.interviewerLost ? undefined : iv.sessionId;
    const project = resume ? undefined : { decisionsMd: p.decisionsMarkdown(), files: await p.git.lsFiles() };
    const prompt = interviewPrompt({ interview: iv, project, briefNow });
    let run;
    try {
      run = await this.runStructured('interview', prompt, resume ? { resume } : { newSession: randomUUID() });
      if (briefNow && !iv.feedback && (run.output as InterviewOutput).kind === 'question') {
        run = await this.runStructured('interview', prompt, { resume: run.res.sessionId });
        if ((run.output as InterviewOutput).kind === 'question') throw new Error('The interviewer kept asking instead of writing the brief.');
      }
      this.interviewerLost = false;
    } catch (err) {
      // Retry starts a new conversation; the prompt holds the whole interview.
      this.interviewerLost = true;
      // Stopped meanwhile: nobody is waiting for this turn any more.
      if (!this.sameInterview(started)) return;
      throw err;
    }
    if (!this.sameInterview(started)) return;
    const output = run.output as InterviewOutput;
    const sessionId = run.res.sessionId;
    if (output.kind === 'brief') p.append({ type: 'interview_brief', runId: run.runId, sessionId, brief: output.brief! }, 'builder');
    else p.append({ type: 'interview_question', runId: run.runId, sessionId, question: { ...output.question!, id: run.runId } }, 'builder');
  }

  private interviewerLost = false;

  private sameInterview(startedSeq?: number) {
    return !!this.p.state().interview && this.p.log.all().findLast(e => e.type === 'interview_started')?.seq === startedSeq;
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
    // The user checks what the prototype shows; the host checks the API log itself.
    let actor: 'user' | 'host' = 'user';
    if (verdict === 'works' && claim.apiLogFilter) {
      const proposed = this.p.log.all().findLast(e => e.type === 'claim' && e.claim.id === claimId)?.ts;
      const why = checkApiLog(claim, this.p.apiLog.matching(claim.apiLogFilter, proposed));
      if (why) {
        verdict = 'fails';
        comment = `API log check: ${why}.`;
        actor = 'host';
      }
    }
    const ev = this.p.append({ type: 'verification', claimId, verdict: { verdict, comment: comment?.trim() || undefined, ts: new Date().toISOString() } }, actor);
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
    return { verdict, comment };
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
      if (s.pendingQuestions.length) return this.p.setPhase('interviewing');
      if (s.pendingRepair) return this.p.setPhase('awaiting_repair_review', s.pendingRepair.claimId);
      if (s.interview?.waitingFor === 'interviewer') { await this.interviewTurn(s.interview); continue; }
      if (s.interview) return this.p.setPhase('interview');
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
      timeoutMs: opts.timeoutMs ?? (mode === 'build' ? config.timeouts.buildMs : mode === 'interview' ? config.timeouts.interviewMs : config.timeouts.testAuthorMs),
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

  private async guard(mode: Mode, runId: string) {
    const reverted = await enforceWritePolicy(this.p.git, this.p.dir, mode);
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
    p.setPhase('compiling', 'Installing and type-checking');
    if (output.dependencies?.length) await this.addDependencies(output.dependencies, run.runId);
    let attempts = 0;
    for (;;) {
      const errors = await this.typecheck(['app/web', 'app/api']);
      if (!errors) break;
      if (attempts >= 2) {
        p.append({ type: 'compile_errors', runId: run.runId, errors: errors.slice(0, 8000) });
        p.progress(run.runId, 'error', 'Still does not compile after two fixes; showing the prototype anyway.');
        break;
      }
      attempts++;
      p.append({ type: 'compile_errors', runId: run.runId, errors: errors.slice(0, 8000) });
      p.setPhase('building', `Fixing compile errors (attempt ${attempts})`);
      const fix = await this.runStructured('build', compileFixPrompt(errors), { resume: sessionId });
      await this.guard('build', fix.runId);
      const fixed = fix.output as BuildOutput;
      if (fixed.mode === 'built') {
        output = { ...output, ...fixed, claims: fixed.claims?.length ? fixed.claims : output.claims };
        if (fixed.dependencies?.length) await this.addDependencies(fixed.dependencies, fix.runId);
      }
      p.setPhase('compiling', 'Type-checking');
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
          verifyHow: c.evidence === 'persisted' ? [...c.verifyHow, PERSIST_STEP] : c.verifyHow,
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
    const file = path.join(this.p.dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, string>>;
    for (const d of deps) {
      const key = d.dev ? 'devDependencies' : 'dependencies';
      pkg[key] ??= {};
      if (!pkg[key][d.name]) pkg[key][d.name] = d.version ?? 'latest';
    }
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
    this.p.progress(runId, 'info', `Adding packages: ${deps.map(d => d.name).join(', ')}`);
    await this.p.npmInstall(runId);
  }

  private async typecheck(projects: string[]): Promise<string | undefined> {
    const tsc = path.join(this.p.dir, 'node_modules', 'typescript', 'bin', 'tsc');
    const outputs: string[] = [];
    for (const proj of projects) {
      const r = await exec(process.execPath, [tsc, '--noEmit', '-p', proj], { cwd: this.p.dir, timeoutMs: 180_000 });
      if (r.code !== 0) outputs.push(`# ${proj}\n${(r.stdout + r.stderr).trim()}`);
    }
    return outputs.length ? outputs.join('\n\n') : undefined;
  }

  // ---------- tests ----------

  private async suite(trigger: 'after_build' | 'manual' | 'after_repair'): Promise<TestResult[]> {
    const specs = specFiles(this.p.dir);
    if (!specs.length) return [];
    this.p.setPhase('running_tests', `Running ${specs.length} test file${specs.length > 1 ? 's' : ''}`);
    const runId = `tests-${Date.now().toString(36)}`;
    const run = await withTestInstance(this.p, inst => runPlaywright(this.p, inst, [], l => this.p.progress(runId, 'info', l)));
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
    // A regressed or broken claim whose tests all pass again (the builder restored it) is tested again.
    for (const c of Object.values(this.p.state().claims)) {
      if ((c.status !== 'regressed' && c.status !== 'broken') || !c.testFiles.length) continue;
      const mine = results.filter(r => r.claimId === c.id);
      if (mine.length && mine.every(r => r.status === 'passed')) this.status(c.id, 'tested', 'its test passes again');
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

  private async repairOne(claim: Claim, result: TestResult, inst: import('../runtime/procs.ts').PrototypeInstance) {
    const specFile = claim.testFiles.find(f => f.endsWith('.spec.ts')) ?? result.file;
    const locatorFile = claim.testFiles.find(f => f.startsWith('tests/locators/')) ?? `tests/locators/${claim.id}.ts`;
    const read = (rel: string) => { try { return fs.readFileSync(path.join(this.p.dir, rel), 'utf8'); } catch { return ''; } };
    const snapshot = await ariaSnapshot(this.p, inst.opts.web);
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
    const changed = (await this.p.git.changedPaths()).filter(f => f.startsWith('tests/locators/'));
    if (out.cannotRepair || !out.changed || !changed.length) {
      await this.p.git.revert(changed);
      this.status(claim.id, 'regressed', out.cannotRepair ? `${out.cannotRepair.reason}: ${out.cannotRepair.detail}` : 'the test fails and no locator change fixes it');
      return;
    }
    const rerun = await runPlaywright(this.p, inst, [specFile]);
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
      const snapshot = await ariaSnapshot(p, inst.opts.web);
      let testids = '{}';
      try { testids = fs.readFileSync(path.join(p.dir, 'contracts', 'testids.json'), 'utf8'); } catch { /* none */ }
      const prompt = testAuthorPrompt({ claims, apiLog, ariaSnapshot: snapshot, testids, existingTests: specFiles(p.dir) });
      const run = await this.runStructured('test-author', prompt, { newSession: randomUUID(), claimIds: ids });
      await this.guard('test-author', run.runId);
      let out = run.output as { tests: { claimId: string; specFile: string; locatorFile?: string; kind: string }[] };
      const session = run.res.sessionId;

      // lint, with one round of feedback
      const lint = () => out.tests.flatMap(t => {
        const c = claims.find(x => x.id === t.claimId);
        return c ? lintClaimTests(p.dir, c, t.specFile, t.locatorFile) : [];
      });
      let problems = [...lint(), ...(await this.typecheckTests())];
      if (problems.length && session) {
        p.progress(run.runId, 'info', `Test rules violated; asking for a fix:\n${problems.join('\n')}`);
        const fix = await this.runStructured('test-author', `The host checked your tests and found problems. Fix them and return the structured answer again.\n\n${problems.map(x => `- ${x}`).join('\n')}`, { resume: session, claimIds: ids });
        await this.guard('test-author', fix.runId);
        out = fix.output as typeof out;
        problems = [...lint(), ...(await this.typecheckTests())];
      }

      p.setPhase('running_tests', 'Running the new tests');
      const specs = out.tests.map(t => t.specFile).filter(f => fs.existsSync(path.join(p.dir, f)));
      let results = specs.length ? (await runPlaywright(p, inst, specs, l => p.progress(run.runId, 'info', l))).results : [];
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
        const specs2 = out.tests.map(t => t.specFile).filter(f => fs.existsSync(path.join(p.dir, f)));
        results = specs2.length ? (await runPlaywright(p, inst, specs2)).results : [];
      }

      p.append({ type: 'test_run', runId: run.runId, trigger: 'after_authoring', results });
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
    const out = await this.typecheck(['tests']);
    return out ? [`TypeScript errors in tests:\n${out.slice(0, 4000)}`] : [];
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

export function orchestratorFor(p: Project): Orchestrator {
  let o = orchestrators.get(p.name);
  if (!o) {
    o = new Orchestrator(p);
    orchestrators.set(p.name, o);
    // pick up where the project left off once its servers are up
    o.kick();
  }
  return o;
}

export type { LogEvent };
