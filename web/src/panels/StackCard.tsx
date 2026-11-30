import { useState } from 'react';
import type { ProjectState, StackCommand, StackManifest } from '@tdd/shared';
import { post } from '../api.ts';

/** A program given as a path runs code from the project itself; worth a second look before approving. */
const isProjectFile = (cmd: string) => /[\\/]/.test(cmd) || cmd.startsWith('.');

function Command({ c, label }: { c: StackCommand; label?: string }) {
  const env = Object.entries(c.env ?? {});
  const line = [c.cmd, ...c.args].map(a => (/\s/.test(a) || a === '' ? JSON.stringify(a) : a)).join(' ');
  const name = label ?? c.label;
  return (
    <li className="stack-cmd">
      {name && name !== line && <span className="stack-cmd-label">{name}</span>}
      <code>{line}</code>
      {isProjectFile(c.cmd) && <span className="badge warn">runs a file from the project</span>}
      {c.cwd && <span className="hint"> in {c.cwd}</span>}
      {env.length > 0 && <span className="hint"> env: {env.map(([k, v]) => `${k}=${v}`).join(', ')}</span>}
    </li>
  );
}

function Commands({ title, list }: { title: string; list: (StackCommand & { id?: string })[] }) {
  if (!list.length) return null;
  return (
    <div className="stack-section">
      <h4>{title}</h4>
      <ul>{list.map((c, i) => <Command key={i} c={c} label={c.id} />)}</ul>
    </div>
  );
}

function Manifest({ m }: { m: StackManifest }) {
  return (
    <>
      <Commands title="Install" list={[...m.install.steps, ...m.install.once]} />
      <Commands title="Check after every build" list={[...m.check, ...m.checkTests]} />
      <Commands title="Run" list={m.processes} />
      <Commands title="Test" list={[m.test.command]} />
      {m.observe && <Commands title="Snapshot for test authors" list={[m.observe]} />}
      <div className="stack-section">
        <h4>You will see</h4>
        <p>{m.preview.kind === 'url' ? `A page in the Prototype panel (${m.preview.url})` : m.preview.kind === 'window' ? 'The program in its own window, started with Run' : 'The program\'s output'}</p>
      </div>
      <div className="stack-section">
        <h4>The builder may write</h4>
        <p><code>{[...m.paths.app, ...m.paths.contracts].join(', ') || 'nothing'}</code>; tests in <code>{m.paths.tests.join(', ')}</code></p>
        {m.paths.harness.length > 0 && <p className="hint">Locked after setup: <code>{m.paths.harness.join(', ')}</code></p>}
        {m.ignore.length > 0 && <p className="hint">Not committed (added to .gitignore): <code>{m.ignore.join(', ')}</code></p>}
      </div>
    </>
  );
}

/** The stack the builder proposed for a new project: every command it would run, and Approve / Reject. */
export function StackCard({ state }: { state: ProjectState }) {
  const prop = state.stackProposal;
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [error, setError] = useState('');

  if (!prop) {
    return (
      <div className="placeholder stack-wait">
        {state.importedFrom
          ? (state.phase === 'setting_up'
            ? <p>The builder is reading the imported code to work out its stack…</p>
            : <p>The code from <code>{state.importedFrom}</code> is here. Say what you want to do with it: the builder first works out the stack it already uses, and nothing runs until you approve it.</p>)
          : state.phase === 'setting_up'
            ? <p>The builder is choosing a tech stack and writing the skeleton…</p>
            : <p>Say what you want to build. The builder proposes a tech stack, and nothing runs until you approve it.</p>}
      </div>
    );
  }
  const act = async (path: string, body: object) => {
    setError('');
    try { await post(`/api/projects/${state.name}/stack/${path}`, body); setComment(''); setRejecting(false); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  return (
    <div className="stack-card" role="region" aria-label="Proposed stack">
      <h3>Proposed stack: {prop.manifest.name}</h3>
      <p>{prop.summary}</p>
      {prop.manifest.requires.length > 0 && (
        <div className="stack-section">
          <h4>Programs it needs</h4>
          <ul>
            {prop.manifest.requires.map(r => {
              const missing = prop.missing.find(t => t.cmd === r.cmd);
              return (
                <li key={r.cmd}>
                  <code>{r.cmd}</code>: {r.why}{' '}
                  {!missing ? <span className="badge ok">found</span>
                    : missing.install ? <span className="badge warn">not found; installed after you approve with:</span>
                    : <span className="badge bad">not found; install it yourself</span>}
                  {missing?.install && <ul><Command c={missing.install} /></ul>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <Manifest m={prop.manifest} />
      {error && <p role="alert" className="error-text">{error}</p>}
      {rejecting ? (
        <form className="stack-reject" onSubmit={e => { e.preventDefault(); void act('reject', { hash: prop.hash, comment }); }}>
          <label>What should change?
            <textarea aria-label="What should change in the stack" value={comment} onChange={e => setComment(e.target.value)} rows={3} />
          </label>
          <div className="dialog-buttons">
            <button type="button" onClick={() => setRejecting(false)}>Cancel</button>
            <button type="submit" disabled={!comment.trim()}>Send to the builder</button>
          </div>
        </form>
      ) : (
        <div className="dialog-buttons">
          <button type="button" onClick={() => setRejecting(true)}>Reject…</button>
          <button type="button" className="primary" onClick={() => void act('approve', { hash: prop.hash })}>Approve stack</button>
        </div>
      )}
    </div>
  );
}
