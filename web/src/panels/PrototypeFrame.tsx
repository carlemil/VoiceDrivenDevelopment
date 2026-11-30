import { useEffect, useRef, useState } from 'react';
import type { OutputLine, ProjectState } from '@tdd/shared';
import { post } from '../api.ts';
import { StackCard } from './StackCard.tsx';

function Output({ lines }: { lines: OutputLine[] }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [lines.length]);
  return (
    <div className="output" role="log" aria-label="Program output">
      {lines.length
        ? lines.map((l, i) => <div key={i} className={`output-line proc-${l.proc}`}><span className="output-proc">{l.proc}</span> {l.text}</div>)
        : <p className="hint">No output yet.</p>}
      <div ref={end} />
    </div>
  );
}

/** What the prototype offers and how to drive it; shared by the prototype toolbar and the Settings menu. */
export interface PrototypeControls {
  kind: 'url' | 'window' | 'none';
  url?: string;
  restartLabel?: string;
  /** What is happening ("Restarting the API…") or what failed; empty when nothing is. */
  busy: string;
  call: (path: string, doing: string) => Promise<void>;
}

export function usePrototypeControls(state: ProjectState | undefined): PrototypeControls {
  const [busy, setBusy] = useState('');
  const preview = state?.preview;
  const legacyPort = state?.ports?.web;
  const url = preview?.kind === 'url' ? preview.url : !preview && legacyPort ? `http://127.0.0.1:${legacyPort}/` : undefined;
  const restartLabel = preview?.restartLabel ?? (preview ? undefined : 'API');
  async function call(path: string, doing: string) {
    if (!state) return;
    setBusy(doing);
    try {
      await post(`/api/projects/${state.name}/${path}`);
    } catch (err) {
      setBusy(`Failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setBusy('');
  }
  return { kind: preview?.kind ?? 'url', url, restartLabel, busy, call };
}

/** The Settings menu's prototype actions: reload, restart and open in its own tab. */
export function prototypeMenuItems(c: PrototypeControls, onReload: () => void, hasStack: boolean) {
  if (!hasStack) return [];
  const items: { label: string; onClick: () => void; disabled?: boolean }[] = [];
  if (c.kind === 'url') items.push({ label: 'Reload prototype', onClick: onReload, disabled: !c.url });
  if (c.restartLabel) {
    items.push({ label: `Restart ${c.restartLabel}`, onClick: () => { void c.call('restart-api', `Restarting the ${c.restartLabel}…`); }, disabled: (c.kind === 'url' && !c.url) || Boolean(c.busy) });
  }
  const url = c.url;
  if (url) items.push({ label: 'Open in tab', onClick: () => { window.open(url, '_blank', 'noreferrer'); } });
  return items;
}

export function PrototypeFrame({ state, output, reloadToken, controls }: { state: ProjectState; output: OutputLine[]; reloadToken: number; controls: PrototypeControls }) {
  const { url, busy, call, kind } = controls;
  const preview = state.preview;

  if (state.needsStack) {
    return (
      <section className="panel prototype" aria-label="Prototype panel">
        <div className="toolbar"><h2>Stack</h2></div>
        <StackCard state={state} />
      </section>
    );
  }

  return (
    <section className="panel prototype" aria-label="Prototype panel">
      {/* Three columns, so the title stays centred: Run/Stop on the left, the busy note on the right.
          Reload, restart and open-in-a-tab are in the Settings menu. */}
      <div className="toolbar prototype-toolbar">
        <div className="toolbar-side">
          {kind !== 'url' && (preview?.running
            ? <button type="button" onClick={() => call('live/stop', 'Stopping…')} disabled={Boolean(busy)}>Stop</button>
            : <button type="button" onClick={() => call('live/start', 'Starting…')} disabled={Boolean(busy)}>Run</button>)}
        </div>
        <h2 className="prototype-title">Prototype<span className="title-sep" aria-hidden="true"> · </span><span className="title-project">{state.name}</span></h2>
        <div className="toolbar-side toolbar-end">{busy && <span className="hint" role="status">{busy}</span>}</div>
      </div>
      {kind === 'url'
        ? (url
          ? <iframe key={reloadToken} title="Prototype" src={`${url}?t=${reloadToken}`} />
          : <div className="placeholder">{state.phase === 'error' ? 'The prototype is not running.' : 'Starting the prototype…'}</div>)
        : (
          <>
            {kind === 'window' && (
              <p className="hint window-hint">
                {preview?.running ? 'The program is running in its own window on your desktop.' : 'Press Run to open the program in its own window.'}
              </p>
            )}
            <Output lines={output} />
          </>
        )}
    </section>
  );
}
