import { useState } from 'react';
import type { ProjectState } from '@tdd/shared';
import { post } from '../api.ts';

export function PrototypeFrame({ state, reloadToken, onReload }: { state: ProjectState; reloadToken: number; onReload: () => void }) {
  const [busy, setBusy] = useState('');
  const port = state.ports?.web;
  const url = port ? `http://127.0.0.1:${port}/` : undefined;

  async function restartApi() {
    setBusy('Restarting the API…');
    try {
      await post(`/api/projects/${state.name}/restart-api`);
    } catch (err) {
      setBusy(`Restart failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setBusy('');
  }

  return (
    <section className="panel prototype" aria-label="Prototype panel">
      <div className="toolbar">
        <h2>Prototype</h2>
        <button type="button" onClick={onReload} disabled={!url}>Reload prototype</button>
        <button type="button" onClick={restartApi} disabled={!url || Boolean(busy)}>Restart API</button>
        {url && <a href={url} target="_blank" rel="noreferrer">Open in tab</a>}
        {busy && <span className="hint" role="status">{busy}</span>}
      </div>
      {url
        ? <iframe key={reloadToken} title="Prototype" src={`${url}?t=${reloadToken}`} />
        : <div className="placeholder">{state.phase === 'error' ? 'The prototype is not running.' : 'Starting the prototype…'}</div>}
    </section>
  );
}
