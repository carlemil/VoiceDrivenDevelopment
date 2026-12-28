import { useEffect, useState } from 'react';
import { BUSY_PHASES, type Phase, type ProgressLine, type ProjectState } from '@tdd/shared';

/** The steps of one round, in order. Every phase maps onto exactly one of them (error: the step that failed). */
const STEPS = [
  { key: 'talk', label: 'You describe', phases: ['idle', 'interviewer_thinking', 'interview'] },
  { key: 'build', label: 'Build', phases: ['building', 'interviewing', 'compiling', 'starting'] },
  { key: 'check', label: 'You check claims', phases: ['verifying'] },
  { key: 'tests', label: 'Write tests', phases: ['authoring_tests'] },
  { key: 'run', label: 'Run tests', phases: ['running_tests', 'repairing', 'awaiting_repair_review'] },
] as const satisfies readonly { key: string; label: string; phases: readonly Phase[] }[];

const DOING: Partial<Record<Phase, string>> = {
  interviewer_thinking: 'Interviewing you before building',
  building: 'Building the prototype',
  compiling: 'Type-checking the build',
  starting: 'Starting the prototype',
  authoring_tests: 'Writing tests for the claims you confirmed',
  running_tests: 'Running the tests',
  repairing: 'Repairing a broken test locator',
};

function elapsed(since: string | undefined, now: number): string {
  if (!since) return '';
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const VERB: Record<string, string> = { Write: 'Writing', Edit: 'Editing', MultiEdit: 'Editing', Read: 'Reading', Glob: 'Looking for', Grep: 'Searching' };

/** Turns a progress line into a short "what is happening now" sentence. */
function describe(line: ProgressLine, project: string): string {
  // Absolute paths into the project read better relative to it.
  const text = line.text.replace(/\\/g, '/').replace(new RegExp(`\\S*/\\.projects/${project}/`, 'gi'), '');
  if (line.type === 'tool') {
    const [tool, ...rest] = text.split(' ');
    return VERB[tool] ? `${VERB[tool]} ${rest.join(' ')}` : text;
  }
  const first = text.split('\n')[0];
  return first.length > 160 ? `${first.slice(0, 157)}…` : first;
}

function yourTurn(s: ProjectState): string | undefined {
  const toCheck = Object.values(s.claims).filter(c => c.status === 'proposed').length;
  switch (s.phase) {
    case 'verifying': return `Your turn: check ${toCheck} claim${toCheck === 1 ? '' : 's'} in the Claims panel — try them in the prototype, then mark each one.`;
    case 'interviewing': return `Your turn: answer ${s.pendingQuestions.length} question${s.pendingQuestions.length === 1 ? '' : 's'} below the transcript.`;
    case 'interview': return s.interview?.waitingFor === 'approval'
      ? 'Your turn: read the brief below the transcript, then build it or change it.'
      : 'Your turn: answer the interview question below the transcript.';
    case 'awaiting_repair_review': return 'Your turn: review the proposed test repair at the top of the right column.';
    case 'error': return 'Something failed — read the error above and press Retry.';
    case 'idle': return 'Ready — describe what to build or change next.';
    default: return undefined;
  }
}

/**
 * Where the current round is, as a thin rail of five segments under the top bar:
 * You describe → Build → You check claims → Write tests → Run tests. Steps before the current one are green.
 * The current one is blue and pulsing while the agent works, amber when it is your turn, red on an error.
 */
export function RoundSteps({ phase, failedPhase }: { phase: Phase; failedPhase?: Phase }) {
  const shown = phase === 'error' ? failedPhase ?? 'building' : phase;
  const found = STEPS.findIndex(st => (st.phases as readonly Phase[]).includes(shown));
  const current = found >= 0 ? found : 0;
  const look = phase === 'error' ? 'step-failed' : BUSY_PHASES.includes(phase) ? 'step-working' : 'step-yours';
  return (
    <ol className="round-steps" aria-label="Round steps">
      {STEPS.map((st, i) => (
        <li
          key={st.key}
          className={i === current ? `step-current ${look}` : i < current ? 'step-done' : undefined}
          aria-current={i === current ? 'step' : undefined}
        >
          {st.label}
        </li>
      ))}
    </ol>
  );
}

export function ActivityBar({ state: s, progress }: { state: ProjectState; progress: (ProgressLine & { runId: string })[] }) {
  const [now, setNow] = useState(() => Date.now());
  const busy = BUSY_PHASES.includes(s.phase);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);

  // The websocket's newest line is fresher than the state snapshot; fall back to the snapshot after a reload.
  const latest = [...progress].reverse().find(l => l.type !== 'text' || l.text.length < 400);
  const activity = latest && (!s.phaseSince || latest.ts >= s.phaseSince) ? latest : s.lastActivity;
  const turn = yourTurn(s);

  const headline = busy ? `${DOING[s.phase] ?? s.phase}${s.phaseDetail ? ` — ${s.phaseDetail}` : ''}` : turn ?? '';
  const now_ = busy ? (activity ? describe(activity, s.name) : 'getting started…') : undefined;
  const hint = 'You can type a message or try the prototype at any time, also while the agent works.';

  // One line that truncates, so the bar keeps its height whatever it says: the headline, then (while the agent
  // works) the latest thing it did and how long the step has run. The queued list opens as an overlay.
  return (
    <section className={`activity ${busy ? 'activity-busy' : 'activity-waiting'} activity-${s.phase}`} aria-label="Activity" title={hint}>
      {busy ? <span className="spinner" aria-hidden="true" /> : <span className="status-dot" aria-hidden="true" />}
      <p className="activity-line" title={now_ ? `${headline}\nNow: ${now_}` : headline}>
        <strong>{headline}</strong>
        {now_ && <span className="activity-now" aria-label="Current action"> · {now_}{activity && <time> ({elapsed(activity.ts, now)} ago)</time>}</span>}
      </p>
      {busy && <span className="activity-elapsed" title="How long this step has been running">{elapsed(s.phaseSince, now)}</span>}
      {s.queued.length > 0 && (
        <details className="activity-queued">
          <summary title={s.phase === 'verifying' ? 'Built after every claim has a verdict' : busy ? 'Built when this step finishes' : undefined}>
            {s.queued.length} queued
          </summary>
          <ol aria-label="Queued messages">
            {s.queued.map(q => <li key={q.seq}>{q.text}</li>)}
          </ol>
        </details>
      )}
    </section>
  );
}
