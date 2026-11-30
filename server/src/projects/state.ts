import { testPortKey, type Claim, type LogEvent, type ProjectState, type Question, type TranscriptEntry } from '@tdd/shared';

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
        s.ports = { ...e.live, ...Object.fromEntries(Object.entries(e.test).map(([k, v]) => [testPortKey(k), v])) };
        break;
      case 'project_created':
        if (e.template === 'auto') s.needsStack = true;
        if (e.importedFrom) {
          s.importedFrom = e.importedFrom;
          say(e, 'host', `Imported the code from ${e.importedFrom}.`);
        }
        break;
      case 'stack_proposed':
        s.stackProposal = { runId: e.runId, hash: e.hash, summary: e.summary, manifest: e.manifest, missing: e.missing };
        say(e, 'builder', `${e.summary}
Proposed stack: ${e.manifest.name}. Review it and approve it before anything runs.`);
        break;
      case 'stack_approved':
        if (s.stackProposal?.hash === e.hash) {
          say(e, 'you', `Approved the stack: ${s.stackProposal.manifest.name}.`);
          s.stackName = s.stackProposal.manifest.name;
          s.stackProposal = undefined;
          s.needsStack = false;
        }
        break;
      case 'stack_rejected':
        if (s.stackProposal?.hash === e.hash) {
          say(e, 'you', `Rejected the stack ${s.stackProposal.manifest.name}: ${e.comment}`);
          s.stackProposal = undefined;
        }
        break;
      case 'tool_install':
        say(e, 'host', e.ok ? `${e.cmd} is installed.` : `The installer for ${e.cmd} failed: ${e.detail}`);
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
