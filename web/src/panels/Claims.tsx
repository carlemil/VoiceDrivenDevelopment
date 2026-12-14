import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { describeApiCheck, expectedStatus, isApiLogStep, type Claim, type ProjectState, type VerdictKind } from '@tdd/shared';
import { post } from '../api.ts';
import { CollapsiblePanel } from '../layout/Collapsible.tsx';

const STATUS_LABEL: Record<Claim['status'], string> = {
  proposed: 'to check',
  confirmed: 'confirmed',
  failed: 'fails',
  skipped: 'skipped',
  deprecated: 'deprecated',
  tested: 'tested',
  test_failed_at_authoring: 'test could not be written',
  superseded: 'replaced',
  broken: 'broken',
  regressed: 'regressed',
};

const EVIDENCE_LABEL: Record<Claim['evidence'], string> = {
  'ui': 'Check in the prototype',
  'api-log': 'API checked for you',
  'persisted': 'Survives an API restart',
};

/** "This replaces …" note: a plain sentence first, the ids and test files tucked under Details. */
function Replaces({ claim, all }: { claim: Claim; all: Record<string, Claim> }) {
  const old = claim.supersedes.map(id => ({ id, claim: all[id] }));
  const texts = old.map(o => o.claim?.text ?? 'something you confirmed earlier');
  return (
    <div className="supersedes" role="note" aria-label={`Replaces earlier behaviour ${claim.id}`}>
      {texts.length === 1 ? (
        <p>This replaces something you confirmed earlier: <q>{texts[0]}</q></p>
      ) : (
        <>
          <p>This replaces {texts.length} things you confirmed earlier:</p>
          <ul>{texts.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </>
      )}
      <details className="supersedes-details">
        <summary>Details <span className="chevron" aria-hidden="true" /></summary>
        <ul>
          {old.map(o => (
            <li key={o.id}>
              <strong>{o.id}</strong>{o.claim ? ` (${STATUS_LABEL[o.claim.status]})` : ' (not found)'}
              {o.claim?.testFiles.length
                ? <> — removed on confirm: {o.claim.testFiles.map(f => <code key={f}>{f}</code>)}</>
                : ' — no test to remove'}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function ClaimCard({ project, claim, all, onShowApi }: { project: string; claim: Claim; all: Record<string, Claim>; onShowApi: (c: Claim) => void }) {
  const [mode, setMode] = useState<'fails' | 'skipped' | undefined>();
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  // A claim that just got its verdict stays here, the same size, showing its new state, until it moves down.
  const decided = claim.status !== 'proposed';

  async function send(verdict: VerdictKind) {
    try {
      const withComment = verdict === 'fails' || verdict === 'skipped';
      await post(`/api/projects/${project}/verify`, { claimId: claim.id, verdict, comment: withComment ? comment : undefined });
      setError(''); // the comment form stays open while the card shows its new state, so its size does not jump
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <li className={decided ? `claim leaving leaving-${claim.status}` : 'claim'} aria-label={`Claim ${claim.id}`} data-flip={claim.id}>
      <div className="claim-head">
        <strong>{claim.id}</strong>
        <span className={`badge evidence-${claim.evidence}`}>{EVIDENCE_LABEL[claim.evidence]}</span>
        {decided && <span className={`badge verdict-badge status-${claim.status}`} role="status">{STATUS_LABEL[claim.status]}</span>}
      </div>
      <p className="claim-text">{claim.text}</p>
      <ol className="steps">
        {(claim.apiLogFilter ? claim.verifyHow.filter(s => !isApiLogStep(s)) : claim.verifyHow).map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      {claim.apiLogFilter && !decided && (
        <p className="api-check" role="note">
          When you press Works, the host checks the API log for <code>{describeApiCheck(claim.apiLogFilter, expectedStatus(claim))}</code> and marks the claim failed if it is not there.
        </p>
      )}
      {claim.supersedes.length > 0 && <Replaces claim={claim} all={all} />}
      {claim.apiLogFilter && (
        <button type="button" className="link" onClick={() => onShowApi(claim)}>Show in API log {claim.id}</button>
      )}
      <fieldset className="verdict-controls" disabled={decided}>
        <div className="verdicts">
          <button type="button" className="ok" onClick={() => send('works')}>Mark works {claim.id}</button>
          <button type="button" className="bad" onClick={() => setMode('fails')} aria-pressed={mode === 'fails'}>Mark fails {claim.id}</button>
          <button type="button" onClick={() => setMode('skipped')} aria-pressed={mode === 'skipped'}>Skip {claim.id}</button>
        </div>
        <div className="verdicts verdicts-secondary">
          <button type="button" aria-label={`Outdated by my messages ${claim.id}`}
            title="Something you said in the chat since this build makes this claim obsolete. It gets no test and the builder will not keep it."
            onClick={() => send('deprecated')}>Outdated by my messages</button>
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
      </fieldset>
      {error && <p role="alert" className="error-text">{error}</p>}
    </li>
  );
}

/** How long a card that just got a verdict stays in place, showing its new state, before it moves down. */
const HOLD_MS = 900;
const MOVE_MS = 450;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * Claims that just left `proposed`. They keep their place in the open list for HOLD_MS so the user sees the
 * new state, then drop out and render in the history. The state is set in a layout effect, so the card
 * never disappears for a frame in between.
 */
function useLeaving(claims: Record<string, Claim>, project: string) {
  const prev = useRef<{ project: string; proposed: Set<string> }>({ project, proposed: new Set() });
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  useLayoutEffect(() => {
    const switched = prev.current.project !== project;
    const was = switched ? new Set<string>() : prev.current.proposed;
    const now = new Set(Object.values(claims).filter(c => c.status === 'proposed').map(c => c.id));
    prev.current = { project, proposed: now };
    if (switched) { setLeaving(new Set()); return; }
    const left = [...was].filter(id => !now.has(id) && claims[id]);
    if (left.length === 0) return;
    setLeaving(s => new Set([...s, ...left]));
    // Not cleared when claims change again: every state update re-runs this effect.
    const t = setTimeout(() => {
      timers.current.delete(t);
      setLeaving(s => { const n = new Set(s); left.forEach(id => n.delete(id)); return n; });
    }, reducedMotion() ? 300 : HOLD_MS);
    timers.current.add(t);
  }, [claims, project]);
  useLayoutEffect(() => () => { timers.current.forEach(clearTimeout); }, []);
  // Claims that left `proposed` in this very render are not in `leaving` until the effect runs; count them
  // in now, so no render ever shows them in the history before their hold is over.
  const was = prev.current.project === project ? prev.current.proposed : new Set<string>();
  const justLeft = [...was].filter(id => claims[id] && claims[id].status !== 'proposed');
  return justLeft.length ? new Set([...leaving, ...justLeft]) : leaving;
}

/** Layout position of an element relative to the document, ignoring transforms and scrolling. */
function layoutPos(el: HTMLElement) {
  let x = 0, y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) { x += e.offsetLeft; y += e.offsetTop; }
  return { x, y };
}

/**
 * FLIP: after every render, elements marked data-flip="<claim id>" that changed position animate from where
 * they were to where they are. A claim keeps its key when it moves from the open list to the history, so the
 * moved claim glides down and the cards below it slide up.
 */
function flipPositions(el: HTMLElement) {
  const base = layoutPos(el);
  const out = new Map<string, { node: HTMLElement; x: number; y: number }>();
  for (const node of el.querySelectorAll<HTMLElement>('[data-flip]')) {
    const p = layoutPos(node);
    out.set(node.dataset.flip!, { node, x: p.x - base.x, y: p.y - base.y });
  }
  return out;
}

function useFlip(root: RefObject<HTMLElement | null>) {
  // Measured while rendering, before React changes the DOM, so "before" is the layout on screen right now. Keeping
  // the positions from the previous commit instead goes stale when only a card re-renders (opening the comment
  // form of Fail or Skip): the cards below then jump by the form's height when the verdict arrives.
  const before = useRef(new Map<string, { x: number; y: number }>());
  if (root.current) before.current = flipPositions(root.current);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || reducedMotion()) return;
    for (const [key, pos] of flipPositions(el)) {
      const old = before.current.get(key);
      if (!old) continue;
      const dx = old.x - pos.x, dy = old.y - pos.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      pos.node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
        { duration: MOVE_MS, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  });
}

/**
 * "confirmed" alone reads as "its test is confirmed". A confirmed claim without a test says so, and while a
 * test-author run is writing it (authoring_tests names the claim ids; its own run of the new tests is
 * "Running the new tests") it says "writing test…". The status itself is unchanged.
 */
function label(c: Claim, state: ProjectState): { text: string; working?: boolean } {
  if (c.status !== 'confirmed' || c.testFiles.length) return { text: STATUS_LABEL[c.status] };
  const writing = (state.phase === 'authoring_tests' && (state.phaseDetail ?? '').split(/[\s,]+/).includes(c.id))
    || (state.phase === 'running_tests' && state.phaseDetail === 'Running the new tests');
  return writing ? { text: 'writing test…', working: true } : { text: 'confirmed, no test yet' };
}

/** Claims whose fresh test never passed: say why, and let the user have it written again. */
function RewriteButton({ project, ids, label }: { project: string; ids: string[]; label: string }) {
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  return (
    <>
      <button type="button" className="link" disabled={sent}
        title="Removes the test that never passed and has the builder write a new one against the program as it is now."
        onClick={async () => {
          try { setSent(true); await post(`/api/projects/${project}/tests/rewrite`, { claimIds: ids }); setError(''); }
          catch (err) { setSent(false); setError(err instanceof Error ? err.message : String(err)); }
        }}>{label}</button>
      {error && <span role="alert" className="error-text"> {error}</span>}
    </>
  );
}

const needsAttention = (c: Claim) => c.status === 'test_failed_at_authoring' || c.status === 'broken' || c.status === 'regressed';

function HistoryItem({ claim: c, state }: { claim: Claim; state: ProjectState }) {
  const l = label(c, state);
  return (
    <li className={`status-${c.status}`} data-flip={c.id}>
      <span className={`badge status-${c.status}${l.working ? ' badge-working' : ''}`}>{l.text}</span>{' '}
      <strong>{c.id}</strong> {c.text}
      {c.verdict?.comment && <div className="comment">“{c.verdict.comment}”</div>}
      {c.status === 'test_failed_at_authoring' && (
        <div className="comment">
          {c.statusReason ? `${c.statusReason.replace(/\.+$/, '')}. ` : ''}
          <RewriteButton key={c.statusReason ?? ''} project={state.name} ids={[c.id]} label={`Write test again ${c.id}`} />
        </div>
      )}
      {(c.status === 'regressed' || c.status === 'broken') && (
        <div className="comment">
          {c.statusReason ? `${c.statusReason.replace(/\.+$/, '')}. ` : ''}It goes back to tested once its test passes in a test run.
        </div>
      )}
    </li>
  );
}

export function Claims({ state, onShowApi }: { state: ProjectState; onShowApi: (c: Claim) => void }) {
  const claims = Object.values(state.claims).sort((a, b) => a.id.localeCompare(b.id));
  const leaving = useLeaving(state.claims, state.name);
  const root = useRef<HTMLDetailsElement>(null);
  useFlip(root);
  const open = claims.filter(c => c.status === 'proposed' || leaving.has(c.id));
  const done = claims.filter(c => c.status !== 'proposed' && !leaving.has(c.id)).reverse();
  const toCheck = claims.filter(c => c.status === 'proposed').length;
  const unwritten = claims.filter(c => c.status === 'test_failed_at_authoring').map(c => c.id);
  // The gate note starts open; once folded it stays folded in this browser.
  const [gateOpen, setGateOpen] = useState(() => { try { return localStorage.getItem('tdd.claims.gateOpen') !== '0'; } catch { return true; } });
  const toggleGate = (next: boolean) => {
    setGateOpen(next);
    try { localStorage.setItem('tdd.claims.gateOpen', next ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  // Claims handled in earlier rounds stay folded away unless the user opens them; the choice is kept in this browser.
  const [historyOpen, setHistoryOpen] = useState(() => { try { return localStorage.getItem('tdd.claims.historyOpen') === '1'; } catch { return false; } });
  const toggleHistory = (next: boolean) => {
    setHistoryOpen(next);
    try { localStorage.setItem('tdd.claims.historyOpen', next ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  // Claims that still want something from the user stay in sight above the fold.
  const attention = done.filter(needsAttention);
  const handled = done.filter(c => !needsAttention(c));
  return (
    <CollapsiblePanel id="claims" title="Claims" className="claims" panelRef={root} openOn={toCheck > 0 && open.map(c => c.id).join(' ')}
      badge={toCheck > 0 && <span className="count">{toCheck} to check</span>}>
      {open.length > 0 && (
        <details className="gate" open={gateOpen} onToggle={e => toggleGate(e.currentTarget.open)}>
          <summary role="status">Check every claim before the next build. <span className="chevron" aria-hidden="true" /></summary>
          <p>Messages you send now are queued, not lost.</p>
          {open.some(c => c.supersedes.length > 0) && (
            <p>When a claim replaces something: if it works, the new behaviour takes over and the old test is retired; if it fails, the old behaviour stays.</p>
          )}
        </details>
      )}
      {open.length > 0 && (
        <ul className="claim-list" aria-label="Claims to check">
          {open.map(c => <ClaimCard key={c.id} project={state.name} claim={c} all={state.claims} onShowApi={onShowApi} />)}
        </ul>
      )}
      {claims.length === 0 && <p className="empty">The builder lists what it built here, one claim at a time.</p>}
      {unwritten.length > 1 && (
        <p className="unwritten-all">
          {unwritten.length} tests could not be written.{' '}
          <RewriteButton key={unwritten.join(' ')} project={state.name} ids={unwritten} label={`Write all ${unwritten.length} again`} />
        </p>
      )}
      {attention.length > 0 && (
        <ul className="claim-history attention" aria-label="Claims that need attention">
          {attention.map(c => <HistoryItem key={c.id} claim={c} state={state} />)}
        </ul>
      )}
      {handled.length > 0 && (
        <details className="history" open={historyOpen} onToggle={e => toggleHistory(e.currentTarget.open)}>
        <summary>
          Handled claims <span className="count">{handled.length}</span>
          <span className="chevron" aria-hidden="true" />
        </summary>
        <ul className="claim-history" aria-label="Checked claims">
          {handled.map(c => <HistoryItem key={c.id} claim={c} state={state} />)}
        </ul>
        </details>
      )}
    </CollapsiblePanel>
  );
}
