import type { Claim, LogEvent, ProjectState, Question, TranscriptEntry } from '@tdd/shared';

/**
 * Rebuilds the materialised view of a project from its event log.
 * Runtime-only fields (phase, queued utterances, ports) are filled in by the manager.
 */
export function reduce(name: string, events: readonly LogEvent[]): ProjectState {
  const s: ProjectState = {
    name,
    iteration: 0,
    phase: 'idle',
    claims: {},
    decisions: {},
    pendingQuestions: [],
    queuedUtterances: 0,
    queued: [],
    transcript: [],
  };
  const bySeq = new Map<number, LogEvent>();
  const repairs = new Map<string, NonNullable<ProjectState['pendingRepair']>>();
  const answered = new Set<string>();
  let openQuestions: Question[] = [];
  const say = (e: LogEvent, who: TranscriptEntry['who'], text: string) =>
    s.transcript.push({ seq: e.seq, ts: e.ts, who, text });

  for (const e of events) {
    bySeq.set(e.seq, e);
    if (e.iteration > s.iteration) s.iteration = e.iteration;
    switch (e.type) {
      case 'utterance':
        say(e, 'you', e.text);
        if (e.channel === 'voice') s.transcript[s.transcript.length - 1].via = 'voice';
        break;
      case 'question':
        openQuestions = e.questions;
        answered.clear();
        say(e, 'builder', e.questions.map(q => q.text).join('\n'));
        break;
      case 'answer':
        answered.add(e.questionId);
        say(e, 'you', `${e.question}\n→ ${e.text}`);
        break;
      case 'interview_started':
        s.interview = { topic: e.topic, waitingFor: 'interviewer', answers: [], enough: false };
        say(e, 'you', `Interview me about: ${e.topic}`);
        if (e.channel === 'voice') s.transcript[s.transcript.length - 1].via = 'voice';
        break;
      case 'interview_question':
        if (s.interview) {
          Object.assign(s.interview, { waitingFor: 'answer', question: e.question, sessionId: e.sessionId });
          say(e, 'builder', e.question.text);
        }
        break;
      case 'interview_answer':
        if (s.interview) {
          s.interview.answers.push({ question: e.question, text: e.text, delegated: e.delegated });
          Object.assign(s.interview, { waitingFor: 'interviewer', question: undefined });
          say(e, 'you', e.text);
        }
        break;
      case 'interview_enough':
        if (s.interview) {
          Object.assign(s.interview, { waitingFor: 'interviewer', question: undefined, enough: true });
          say(e, 'you', "That's enough questions.");
        }
        break;
      case 'interview_brief':
        if (s.interview) {
          Object.assign(s.interview, { waitingFor: 'approval', question: undefined, brief: e.brief, feedback: undefined, sessionId: e.sessionId });
          say(e, 'builder', `The brief is ready: ${e.brief.title}`);
        }
        break;
      case 'interview_feedback':
        if (s.interview) {
          Object.assign(s.interview, { waitingFor: 'interviewer', feedback: e.text });
          say(e, 'you', `Change the brief: ${e.text}`);
        }
        break;
      case 'interview_ended':
        s.interview = undefined;
        if (e.outcome === 'cancelled') say(e, 'host', 'Interview stopped. Nothing was built from it.');
        break;
      case 'builder_run':
        if (e.status === 'error' || e.status === 'timeout') {
          say(e, 'host', `Builder ${e.mode} run ${e.status}${e.error ? `: ${e.error}` : ''}`);
        }
        break;
      case 'build':
        say(e, 'builder', e.summary);
        break;
      case 'compile_errors':
        say(e, 'host', `Compile errors were sent back to the builder.`);
        break;
      case 'guard_revert':
        say(e, 'host', `Guard reverted changes the builder may not make: ${e.paths.join(', ')}`);
        break;
      case 'claim': {
        const c: Claim = {
          ...e.claim,
          status: 'proposed',
          testFiles: [],
          decisionIds: [],
        };
        s.claims[c.id] = c;
        break;
      }
      case 'verification': {
        const c = s.claims[e.claimId];
        if (c) c.verdict = e.verdict;
        break;
      }
      case 'claim_status': {
        const c = s.claims[e.claimId];
        if (c) { c.status = e.status; c.statusReason = e.reason; }
        break;
      }
      case 'decision': {
        const prev = s.decisions[e.decisionId];
        s.decisions[e.decisionId] = {
          id: e.decisionId,
          text: prev && e.status === 'revoked' ? prev.text : e.text,
          kind: e.kind,
          status: e.status,
          sourceSeq: e.source.seq,
          iteration: prev?.iteration ?? e.iteration,
        };
        if (e.revokes && s.decisions[e.revokes]) s.decisions[e.revokes].status = 'revoked';
        const src = bySeq.get(e.source.seq);
        if (src && src.type === 'verification') {
          const c = s.claims[src.claimId];
          if (c && !c.decisionIds.includes(e.decisionId)) c.decisionIds.push(e.decisionId);
        }
        break;
      }
      case 'test_authored': {
        const c = s.claims[e.claimId];
        if (c) c.testFiles = [...new Set([...c.testFiles, ...e.files])];
        break;
      }
      case 'test_removed': {
        const c = s.claims[e.claimId];
        if (c) c.testFiles = c.testFiles.filter(f => !e.files.includes(f));
        break;
      }
      case 'test_run': {
        s.lastTestRun = { ts: e.ts, trigger: e.trigger, results: e.results, error: e.error };
        const passed = e.results.filter(r => r.status === 'passed').length;
        const failed = e.results.filter(r => r.status === 'failed').length;
        say(e, 'host', e.error ? `Test run failed to start: ${e.error}` : `Tests (${e.trigger.replace(/_/g, ' ')}): ${passed} passed, ${failed} failed`);
        break;
      }
      case 'test_repair':
        if (e.accepted === undefined) {
          repairs.set(e.runId, { claimId: e.claimId, runId: e.runId, files: e.files, diff: e.diff, explanation: e.explanation });
          say(e, 'host', `A later change broke the test for ${e.claimId}. The builder proposes a locator fix; please review it.`);
        } else {
          repairs.delete(e.runId);
          say(e, 'host', `Locator repair for ${e.claimId} ${e.accepted ? 'accepted' : 'rejected'}.`);
        }
        break;
      case 'servers':
        s.ports = { web: e.live.web, api: e.live.api, testWeb: e.test.web, testApi: e.test.api };
        break;
      case 'note':
        say(e, 'host', e.text);
        break;
    }
  }
  s.pendingQuestions = openQuestions.filter(q => !answered.has(q.id));
  s.pendingRepair = repairs.values().next().value;
  return s;
}
