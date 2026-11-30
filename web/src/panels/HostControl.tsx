import { useEffect, useRef, useState } from 'react';
import type { HostStatus } from '@tdd/shared';
import { post } from '../api.ts';
import { resetLayout } from '../layout/Resize.tsx';

/** A notice in the top bar when a newer version of the host is waiting to be started. */
export function HostNotice({ host, connected }: { host?: HostStatus; connected: boolean }) {
  const [error, setError] = useState('');
  if (!host?.canRestart) return null;
  let notice: string | undefined;
  if (!connected && host.pendingRestart) notice = 'Restarting the host with the new version…';
  else if (host.pendingRestart && host.busyProjects.length) notice = `New host version — restarting when ${host.busyProjects.join(', ')} finish${host.busyProjects.length === 1 ? 'es' : ''} the current step`;
  else if (host.pendingRestart && !host.autoRestart) notice = 'New host version ready';
  if (!notice && !error) return null;
  return (
    <span className="host-control">
      {notice && (
        <span className="host-notice" role="status" aria-label="Host version" title={host.changedFiles.join('\n')}>
          {notice}
          {connected && host.pendingRestart && !host.autoRestart && !host.busyProjects.length && (
            <button type="button" onClick={() => post('/api/host/restart').then(() => setError('')).catch(e => setError(String(e instanceof Error ? e.message : e)))}>Restart host</button>
          )}
        </span>
      )}
      {error && <span role="alert" className="error-text">{error}</span>}
    </span>
  );
}

function Cog() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

export interface ProjectMenu {
  names: string[];
  current?: string;
  onOpen: (name: string) => void;
  /** Opens the New project dialog, which lives outside the menu so closing the menu doesn't hide it. */
  onCreate: () => void;
  /** Opens the Import project dialog. */
  onImport: () => void;
  /** Deletes the current project, after asking. */
  onDelete: () => void;
}

export interface MenuAction { label: string; onClick: () => void; disabled?: boolean }

/**
 * The cogwheel menu: switch or create a project, the prototype's actions (reload, restart, open in a tab),
 * Auto-restart and Reset layout. Closes on Escape, a click outside it, or after an action.
 */
export function SettingsMenu({ host, connected, layout, projects, actions = [] }: { host?: HostStatus; connected: boolean; layout: boolean; projects: ProjectMenu; actions?: MenuAction[] }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const close = (e: Event) => {
      const el = menu.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !el.contains(e.target as Node)) {
        el.open = false;
        if (e instanceof KeyboardEvent) el.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, []);
  const closeMenu = () => { if (menu.current) menu.current.open = false; };
  return (
    <details className="settings-menu" ref={menu}>
      <summary aria-label="Settings" title="Settings"><Cog /></summary>
      <div className="settings-popover" role="group" aria-label="Settings">
        {projects.names.length > 0 && (
          <>
            <div className="menu-label" id="menu-projects">Projects</div>
            <div className="menu-projects" role="group" aria-labelledby="menu-projects">
              {projects.names.map(n => (
                <button key={n} type="button" className="menu-item" aria-current={n === projects.current ? 'true' : undefined}
                  onClick={() => { closeMenu(); if (n !== projects.current) projects.onOpen(n); }}>
                  <span className="menu-check" aria-hidden="true">{n === projects.current ? '✓' : ''}</span>{n}
                </button>
              ))}
            </div>
            <hr />
          </>
        )}
        <button type="button" className="menu-item" onClick={() => { closeMenu(); projects.onCreate(); }}>Create project…</button>
        <button type="button" className="menu-item" onClick={() => { closeMenu(); projects.onImport(); }}>Import project…</button>
        {projects.current && <button type="button" className="menu-item danger" onClick={() => { closeMenu(); projects.onDelete(); }}>Delete project…</button>}
        {actions.length > 0 && <hr />}
        {actions.map(a => <button key={a.label} type="button" className="menu-item" disabled={a.disabled} onClick={() => { closeMenu(); a.onClick(); }}>{a.label}</button>)}
        {(host?.canRestart || layout) && <hr />}
        {host?.canRestart && (
          <label className="menu-item menu-toggle" title="Restart the host automatically whenever its code changes, as soon as no project is in the middle of a step.">
            <input
              type="checkbox"
              role="switch"
              aria-label="Auto-restart"
              checked={host.autoRestart}
              disabled={!connected}
              onChange={e => post('/api/host/auto-restart', { enabled: e.target.checked }).then(() => setError('')).catch(err => setError(String(err instanceof Error ? err.message : err)))}
            />
            Auto-restart the host when its code changes
          </label>
        )}
        {layout && (
          <button type="button" className="menu-item" onClick={resetLayout} title="Put every panel back in its original place and size.">Reset layout</button>
        )}
        {error && <span role="alert" className="error-text menu-error">{error}</span>}
      </div>
    </details>
  );
}
