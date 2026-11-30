import { useEffect, useState } from 'react';
import { BUSY_PHASES, type Phase, type ProgressLine, type ProjectState } from '@tdd/shared';

/** The steps of one round, in order. Every phase maps onto exactly one of them (error: the step that failed). */
const STEPS = [
  { key: 'talk', label: 'You describe', phases: ['idle'] },
  { key: 'build', label: 'Build', phases: ['setting_up', 'awaiting_stack_approval', 'building', 'interviewing', 'compiling', 'starting'] },
  { key: 'check', label: 'You check claims', phases: ['verifying'] },
  { key: 'tests', label: 'Write tests', phases: ['authoring_tests'] },
  { key: 'run', label: 'Run tests', phases: ['running_tests', 'repairing', 'awaiting_repair_review'] },
] as const satisfies readonly { key: string; label: string; phases: readonly Phase[] }[];

const DOING: Partial<Record<Phase, string>> = {
  setting_up: 'Choosing the stack and writing the skeleton',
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
    case 'awaiting_stack_approval': return 'Your turn: approve or reject the stack on the Proposed stack card.';
    case 'interviewing': return `Your turn: answer ${s.pendingQuestions.length} question${s.pendingQuestions.length === 1 ? '' : 's'} below the transcript.`;
    case 'awaiting_repair_review': return 'Your turn: review the proposed test repair at the top of the right column.';
    case 'error': return 'Something failed — read the error above and press Retry.';
    case 'idle': return 'Ready — describe what to build or change next.';
    default: return undefined;
  }
}

/** Where the current round is: Build → You check claims → Write tests → Run tests. Shown above the prototype. */
export function RoundSteps({ phase, failedPhase }: { phase: Phase; failedPhase?: Phase }) {
  const shown = phase === 'error' ? failedPhase ?? 'building' : phase;
  const found = STEPS.findIndex(st => (st.phases as readonly Phase[]).includes(shown));
  const current = found >= 0 ? found : 0;
  // Exactly one pill is lit: blue and pulsing while the agent works, amber when it is your turn, red on an error.
  const look = phase === 'error' ? 'step-failed' : BUSY_PHASES.includes(phase) ? 'step-working' : 'step-yours';
  return (
    <ol className="round-steps" aria-label="Round steps">
      {STEPS.map((st, i) => (
        <li key={st.key} className={i === current ? `step-current ${look}` : undefined} aria-current={i === current ? 'step' : undefined}>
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
  const sub = busy
    ? activity ? `Now: ${describe(activity, s.name)}` : 'Getting started…'
    : 'You can type a message or try the prototype at any time.';

  // Always exactly two single-line rows, so the bar keeps one height whatever it says.
  // The queued list opens as an overlay instead of pushing the page down.
  return (
    <section className={`activity ${busy ? 'activity-busy' : 'activity-waiting'} activity-${s.phase}`} aria-label="Activity">
      <p className="activity-headline" title={headline}>
        {busy && <span className="spinner" aria-hidden="true" />}
        <strong>{headline}</strong>
        {busy && <span className="activity-elapsed">{elapsed(s.phaseSince, now)}</span>}
      </p>
      <div className="activity-sub">
        <p className="activity-now" aria-label="Current action" title={sub}>
          {sub}
          {busy && activity && <time> · {elapsed(activity.ts, now)} ago</time>}
          {busy && <span className="activity-free"> · you can keep typing and testing meanwhile</span>}
        </p>
        {s.queued.length > 0 && (
          <details className="activity-queued">
            <summary>
              {s.queued.length} message{s.queued.length === 1 ? '' : 's'} queued
              {s.phase === 'verifying' ? ' — built after every claim has a verdict' : busy ? ' — built when this step finishes' : ''}
            </summary>
            <ol aria-label="Queued messages">
              {s.queued.map(q => <li key={q.seq}>{q.text}</li>)}
            </ol>
          </details>
        )}
      </div>
    </section>
  );
}
