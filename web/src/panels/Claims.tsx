import { useState } from 'react';
import type { Claim, ProjectState } from '@tdd/shared';
import { post } from '../api.ts';

const STATUS_LABEL: Record<Claim['status'], string> = {
  proposed: 'to check',
  confirmed: 'confirmed',
  failed: 'fails',
  skipped: 'skipped',
  tested: 'tested',
  test_failed_at_authoring: 'test could not be written',
  superseded: 'replaced',
  broken: 'broken',
  regressed: 'regressed',
};

const EVIDENCE_LABEL: Record<Claim['evidence'], string> = {
  'ui': 'Check in the prototype',
  'api-log': 'Check in the API log',
  'persisted': 'Survives an API restart',
};

function ClaimCard({ project, claim, all, onShowApi }: { project: string; claim: Claim; all: Record<string, Claim>; onShowApi: (c: Claim) => void }) {
  const [mode, setMode] = useState<'fails' | 'skipped' | undefined>();
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');

  async function send(verdict: 'works' | 'fails' | 'skipped') {
    try {
      await post(`/api/projects/${project}/verify`, { claimId: claim.id, verdict, comment: verdict === 'works' ? undefined : comment });
      setError('');
      setMode(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <li className="claim" aria-label={`Claim ${claim.id}`}>
      <div className="claim-head">
        <strong>{claim.id}</strong>
        <span className={`badge evidence-${claim.evidence}`}>{EVIDENCE_LABEL[claim.evidence]}</span>
      </div>
      <p className="claim-text">{claim.text}</p>
      <ol className="steps">
        {claim.verifyHow.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {claim.supersedes.length > 0 && (
        <div className="supersedes" role="note">
          This replaces earlier behaviour:
          <ul>
            {claim.supersedes.map(id => (
              <li key={id}>
                {id}: {all[id]?.text ?? '(unknown)'}
                {all[id]?.testFiles.length ? <> — its test <code>{all[id].testFiles.join(', ')}</code> will be removed if you confirm this.</> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {claim.apiLogFilter && (
        <button type="button" className="link" onClick={() => onShowApi(claim)}>Show in API log {claim.id}</button>
      )}
      <div className="verdicts">
        <button type="button" className="ok" onClick={() => send('works')}>Mark works {claim.id}</button>
        <button type="button" className="bad" onClick={() => setMode('fails')} aria-pressed={mode === 'fails'}>Mark fails {claim.id}</button>
        <button type="button" onClick={() => setMode('skipped')} aria-pressed={mode === 'skipped'}>Skip {claim.id}</button>
      </div>
      {mode && (
        <form className="verdict-form" onSubmit={e => { e.preventDefault(); void send(mode); }}>
          <label>
            {mode === 'fails' ? 'What went wrong?' : 'Why skip it?'}
            <textarea aria-label={`Comment for ${claim.id}`} value={comment} rows={2} onChange={e => setComment(e.target.value)} />
          </label>
          <button type="submit" disabled={!comment.trim()}>Submit verdict {claim.id}</button>
        </form>
      )}
      {error && <p role="alert" className="error-text">{error}</p>}
    </li>
  );
}

export function Claims({ state, onShowApi }: { state: ProjectState; onShowApi: (c: Claim) => void }) {
  const claims = Object.values(state.claims).sort((a, b) => a.id.localeCompare(b.id));
  const open = claims.filter(c => c.status === 'proposed');
  const done = claims.filter(c => c.status !== 'proposed').reverse();
  return (
    <section className="panel claims" aria-label="Claims">
      <h2>Claims {open.length > 0 && <span className="count">{open.length} to check</span>}</h2>
      {open.length > 0 && (
        <div className="gate" role="status">
          Check every claim before the next build. Messages you send now are queued, not lost.
        </div>
      )}
      {open.length > 0 && (
        <ul className="claim-list" aria-label="Claims to check">
          {open.map(c => <ClaimCard key={c.id} project={state.name} claim={c} all={state.claims} onShowApi={onShowApi} />)}
        </ul>
      )}
      {claims.length === 0 && <p className="empty">The builder lists what it built here, one claim at a time.</p>}
      {done.length > 0 && (
        <ul className="claim-history" aria-label="Checked claims">
          {done.map(c => (
            <li key={c.id} className={`status-${c.status}`}>
              <span className={`badge status-${c.status}`}>{STATUS_LABEL[c.status]}</span>{' '}
              <strong>{c.id}</strong> {c.text}
              {c.verdict?.comment && <div className="comment">“{c.verdict.comment}”</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
