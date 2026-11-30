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

export function PrototypeFrame({ state, output, reloadToken, onReload }: { state: ProjectState; output: OutputLine[]; reloadToken: number; onReload: () => void }) {
  const [busy, setBusy] = useState('');
  const preview = state.preview;
  const legacyPort = state.ports?.web;
  const url = preview?.kind === 'url' ? preview.url : !preview && legacyPort ? `http://127.0.0.1:${legacyPort}/` : undefined;
  const restartLabel = preview?.restartLabel ?? (preview ? undefined : 'API');

  async function call(path: string, doing: string) {
    setBusy(doing);
    try {
      await post(`/api/projects/${state.name}/${path}`);
    } catch (err) {
      setBusy(`Failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setBusy('');
  }

  if (state.needsStack) {
    return (
      <section className="panel prototype" aria-label="Prototype panel">
        <div className="toolbar"><h2>Stack</h2></div>
        <StackCard state={state} />
      </section>
    );
  }

  const kind = preview?.kind ?? 'url';
  return (
    <section className="panel prototype" aria-label="Prototype panel">
      <div className="toolbar">
        <h2>Prototype</h2>
        {kind === 'url' && <button type="button" onClick={onReload} disabled={!url}>Reload prototype</button>}
        {kind !== 'url' && (preview?.running
          ? <button type="button" onClick={() => call('live/stop', 'Stopping…')} disabled={Boolean(busy)}>Stop</button>
          : <button type="button" onClick={() => call('live/start', 'Starting…')} disabled={Boolean(busy)}>Run</button>)}
        {restartLabel && (
          <button type="button" onClick={() => call('restart-api', `Restarting the ${restartLabel}…`)} disabled={(kind === 'url' && !url) || Boolean(busy)}>
            Restart {restartLabel}
          </button>
        )}
        {url && <a href={url} target="_blank" rel="noreferrer">Open in tab</a>}
        {state.stackName && <span className="hint stack-name">{state.stackName}</span>}
        {busy && <span className="hint" role="status">{busy}</span>}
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
