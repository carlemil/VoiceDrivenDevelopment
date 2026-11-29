import { useEffect, useState } from 'react';
import { BUSY_PHASES, type Phase, type ProgressLine, type ProjectState } from '@tdd/shared';

/** The steps of one round, in order. Each phase maps onto one of them. */
const STEPS = [
  { key: 'build', label: 'Build', phases: ['building', 'interviewing', 'compiling', 'starting'] },
  { key: 'check', label: 'You check claims', phases: ['verifying'] },
  { key: 'tests', label: 'Write tests', phases: ['authoring_tests'] },
  { key: 'run', label: 'Run tests', phases: ['running_tests', 'repairing', 'awaiting_repair_review'] },
] as const satisfies readonly { key: string; label: string; phases: readonly Phase[] }[];

const DOING: Partial<Record<Phase, string>> = {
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
    case 'awaiting_repair_review': return 'Your turn: review the proposed test repair at the top of the right column.';
    case 'error': return 'Something failed — read the error above and press Retry.';
    case 'idle': return 'Ready — describe what to build or change next.';
    default: return undefined;
  }
}

export function ActivityBar({ state: s, progress }: { state: ProjectState; progress: (ProgressLine & { runId: string })[] }) {
  const [now, setNow] = useState(() => Date.now());
  const busy = BUSY_PHASES.includes(s.phase);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const current = STEPS.findIndex(st => (st.phases as readonly Phase[]).includes(s.phase));
  // The websocket's newest line is fresher than the state snapshot; fall back to the snapshot after a reload.
  const latest = [...progress].reverse().find(l => l.type !== 'text' || l.text.length < 400);
  const activity = latest && (!s.phaseSince || latest.ts >= s.phaseSince) ? latest : s.lastActivity;
  const turn = yourTurn(s);

  return (
    <section className={`activity ${busy ? 'activity-busy' : 'activity-waiting'} activity-${s.phase}`} aria-label="Activity">
      <div className="activity-main">
        <p className="activity-headline">
          {busy && <span className="spinner" aria-hidden="true" />}
          <strong>{busy ? DOING[s.phase] ?? s.phase : turn}</strong>
          {busy && s.phaseDetail && <span className="activity-detail"> — {s.phaseDetail}</span>}
          {busy && <span className="activity-elapsed"> · {elapsed(s.phaseSince, now)}</span>}
        </p>
        {busy && (
          <p className="activity-now" aria-label="Current action">
            {activity ? <>Now: {describe(activity, s.name)} <time>{elapsed(activity.ts, now)} ago</time></> : 'Getting started…'}
          </p>
        )}
        {busy && <p className="activity-free">You can keep typing and testing the prototype meanwhile.</p>}
      </div>
      <ol className="activity-steps" aria-label="Round steps">
        {STEPS.map((st, i) => (
          <li key={st.key} className={i === current ? 'step-current' : current >= 0 && i < current ? 'step-done' : ''} aria-current={i === current ? 'step' : undefined}>
            {st.label}
          </li>
        ))}
      </ol>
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
    </section>
  );
}
