import { useState } from 'react';
import type { ProjectState } from '@tdd/shared';
import { post } from '../api.ts';

/** Where the prototype runs and how to restart its API; shared by the prototype panel and the Settings menu. */
export interface PrototypeControls {
  url?: string;
  /** What is happening ("Restarting the API…") or what failed; empty when nothing is. */
  busy: string;
  restartApi: () => Promise<void>;
}

export function usePrototypeControls(state: ProjectState | undefined): PrototypeControls {
  const [busy, setBusy] = useState('');
  const port = state?.ports?.web;
  const url = port ? `http://127.0.0.1:${port}/` : undefined;
  async function restartApi() {
    if (!state) return;
    setBusy('Restarting the API…');
    try {
      await post(`/api/projects/${state.name}/restart-api`);
    } catch (err) {
      setBusy(`Restart failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setBusy('');
  }
  return { url, busy, restartApi };
}

/** The Settings menu's prototype actions: reload, restart the API and open in its own tab. */
export function prototypeMenuItems(c: PrototypeControls, onReload: () => void) {
  const url = c.url;
  const items: { label: string; onClick: () => void; disabled?: boolean }[] = [
    { label: 'Reload prototype', onClick: onReload, disabled: !url },
    { label: 'Restart API', onClick: () => { void c.restartApi(); }, disabled: !url || Boolean(c.busy) },
  ];
  if (url) items.push({ label: 'Open in tab', onClick: () => { window.open(url, '_blank', 'noreferrer'); } });
  return items;
}

export function PrototypeFrame({ state, reloadToken, controls }: { state: ProjectState; reloadToken: number; controls: PrototypeControls }) {
  const { url, busy } = controls;
  return (
    <section className="panel prototype" aria-label="Prototype panel">
      {/* Three columns, so the title stays centred; the busy note sits on the right.
          Reload, restart and open-in-a-tab are in the Settings menu. */}
      <div className="toolbar prototype-toolbar">
        <div className="toolbar-side" />
        <h2 className="prototype-title">Prototype<span className="title-sep" aria-hidden="true"> · </span><span className="title-project">{state.name}</span></h2>
        <div className="toolbar-side toolbar-end">{busy && <span className="hint" role="status">{busy}</span>}</div>
      </div>
      {url
        ? <iframe key={reloadToken} title="Prototype" src={`${url}?t=${reloadToken}`} />
        : <div className="placeholder">{state.phase === 'error' ? 'The prototype is not running.' : 'Starting the prototype…'}</div>}
    </section>
  );
}
