import { useState } from 'react';
import type { ProjectState } from '@tdd/shared';
import { post } from '../api.ts';
import { CollapsiblePanel } from '../layout/Collapsible.tsx';

export function Tests({ state }: { state: ProjectState }) {
  const run = state.lastTestRun;
  const [error, setError] = useState('');
  const busy = !['idle', 'verifying', 'error'].includes(state.phase);
  const passed = run?.results.filter(r => r.status === 'passed').length ?? 0;
  const failed = run?.results.filter(r => r.status === 'failed').length ?? 0;
  return (
    <CollapsiblePanel id="tests" title="Tests" className="tests" openOn={failed > 0 && run?.ts}
      badge={run && <span className={`count ${failed ? 'bad' : 'ok'}`}>{passed} passed{failed ? `, ${failed} failed` : ''}</span>}>
      <button type="button" disabled={busy} onClick={() => post(`/api/projects/${state.name}/tests/run`).then(() => setError('')).catch(e => setError(String(e.message ?? e)))}>
        Run tests
      </button>
      {error && <p role="alert" className="error-text">{error}</p>}
      {!run && <p className="empty">Tests are written for every claim you confirm.</p>}
      {run?.error && <pre className="error-text">{run.error}</pre>}
      {run && (
        <ul className="test-results" aria-label="Test results">
          {run.results.map(r => (
            <li key={r.file + r.title} className={`test-${r.status}`}>
              <span className={`badge test-${r.status}`}>{r.status}</span> {r.title}
              <div className="file">{r.file}</div>
              {r.error && <details><summary>Error</summary><pre>{r.error}</pre></details>}
            </li>
          ))}
        </ul>
      )}
    </CollapsiblePanel>
  );
}

export function RepairReview({ state }: { state: ProjectState }) {
  const r = state.pendingRepair;
  const [error, setError] = useState('');
  if (!r) return null;
  const act = (what: 'accept' | 'reject') =>
    post(`/api/projects/${state.name}/repair/${r.claimId}/${what}`).then(() => setError('')).catch(e => setError(String(e.message ?? e)));
  return (
    <section className="panel repair" aria-label="Repair review">
      <h2>A test needs a repair: {r.claimId}</h2>
      <p>{state.claims[r.claimId]?.text}</p>
      <p>{r.explanation}</p>
      <p className="hint">Only how the test finds elements changed; what it checks is the same. Accept if the behaviour is still right.</p>
      <pre className="diff" aria-label={`Repair diff ${r.claimId}`}>{r.diff}</pre>
      <div className="verdicts">
        <button type="button" className="ok" onClick={() => act('accept')}>Accept repair {r.claimId}</button>
        <button type="button" className="bad" onClick={() => act('reject')}>Reject repair {r.claimId}</button>
      </div>
      {error && <p role="alert" className="error-text">{error}</p>}
    </section>
  );
}
