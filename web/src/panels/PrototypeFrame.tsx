import { useState } from 'react';
import type { ProjectState } from '@tdd/shared';
import { post } from '../api.ts';

/** Where the prototype runs and how to restart its API; shared by the prototype panel and the Settings menu. */
export interface PrototypeControls {
  url?: string;
  /** The same prototype at this computer's network address, for a phone or another computer on the Wi-Fi. */
  lanUrl?: string;
  /** What is happening ("Restarting the API…") or what failed; empty when nothing is. */
  busy: string;
  restartApi: () => Promise<void>;
}

export function usePrototypeControls(state: ProjectState | undefined, lanAddress?: string): PrototypeControls {
  const [busy, setBusy] = useState('');
  const port = state?.ports?.web;
  const url = port ? `http://127.0.0.1:${port}/` : undefined;
  const lanUrl = port && lanAddress ? `http://${lanAddress}:${port}/` : undefined;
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
  return { url, lanUrl, busy, restartApi };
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
  const { url, lanUrl, busy } = controls;
  return (
    <section className="panel prototype" aria-label="Prototype panel">
      {/* Three columns, so the title stays centred; the busy note sits on the right.
          Reload and restart are in the Settings menu. */}
      <div className="toolbar prototype-toolbar">
        <div className="toolbar-side" />
        <div className="prototype-title">
          <h2>{state.name}</h2>
          {url && <a className="open-tab" href={url} target="_blank" rel="noreferrer" title={url}>Open in new tab<span aria-hidden="true"> ↗</span></a>}
          {lanUrl && (
            <a className="open-tab" href={lanUrl} target="_blank" rel="noreferrer"
              title="Open this address on a phone or computer on the same Wi-Fi">On your network: {lanUrl.replace(/^http:\/\/|\/$/g, '')}</a>
          )}
        </div>
        <div className="toolbar-side toolbar-end">{busy && <span className="hint" role="status">{busy}</span>}</div>
      </div>
      {url
        ? <iframe key={reloadToken} title="Prototype" src={`${url}?t=${reloadToken}`} />
        : <div className="placeholder">{state.phase === 'error' ? 'The prototype is not running.' : 'Starting the prototype…'}</div>}
    </section>
  );
}
