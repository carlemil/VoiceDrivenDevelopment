import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { BUSY_PHASES as BUSY, type ApiLogFilter, type Claim, type ImportSourceInfo, type Phase } from '@tdd/shared';
import { get, post, useHost } from './api.ts';
import { TextChannel } from './channels/TextChannel.tsx';
import { Questions, Transcript } from './panels/Transcript.tsx';
import { PrototypeFrame, prototypeMenuItems, usePrototypeControls } from './panels/PrototypeFrame.tsx';
import { Claims } from './panels/Claims.tsx';
import { RepairReview, Tests } from './panels/Tests.tsx';
import { Decisions } from './panels/Decisions.tsx';
import { ApiLog } from './panels/ApiLog.tsx';
import { BuilderLog } from './panels/BuilderLog.tsx';
import { ActivityBar, RoundSteps } from './panels/ActivityBar.tsx';
import { HostNotice, SettingsMenu } from './panels/HostControl.tsx';
import { ColumnSplitter, useColumns } from './layout/Resize.tsx';
import { PanelColumn, usePanelLayout, type PanelDef, type PanelLayout } from './layout/Panels.tsx';

const DEFAULT_LAYOUT: PanelLayout = {
  left: ['conversation', 'questions', 'composer', 'builder-log'],
  middle: ['prototype'],
  right: ['repair', 'claims', 'tests', 'decisions', 'api-log'],
};

const PHASE_LABEL: Record<Phase, string> = {
  setting_up: 'Choosing the stack',
  awaiting_stack_approval: 'Waiting for your stack approval',
  idle: 'Ready',
  building: 'Building',
  interviewing: 'Waiting for your answers',
  compiling: 'Type-checking',
  starting: 'Starting',
  verifying: 'Waiting for your verdicts',
  authoring_tests: 'Writing tests',
  running_tests: 'Running tests',
  repairing: 'Repairing a test',
  awaiting_repair_review: 'Waiting for your repair review',
  error: 'Error',
};

function useHashProject(): [string | undefined, (p: string) => void] {
  const read = () => decodeURIComponent(location.hash.slice(1)) || undefined;
  const [p, setP] = useState(read);
  useEffect(() => {
    const on = () => setP(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return [p, (name: string) => { location.hash = encodeURIComponent(name); }];
}

/** The New project dialog. `openRef` receives the function that opens it (the menu and the welcome screen call it). */
function NewProject({ onCreated, openRef }: { onCreated: (name: string) => void; openRef: RefObject<(() => void) | null> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const openDialog = () => { setName(''); setError(''); dialog.current?.showModal(); };
  openRef.current = openDialog;
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await post('/api/projects', { name: name.trim() });
      dialog.current?.close();
      onCreated(name.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <dialog ref={dialog} className="new-project-dialog" aria-labelledby="new-project-title" onClick={e => { if (e.target === dialog.current) dialog.current?.close(); }}>
        <form onSubmit={create}>
          <h2 id="new-project-title">New project</h2>
          <label>
            Name
            <input autoFocus aria-label="New project name" placeholder="for example todo" value={name} onChange={e => setName(e.target.value.toLowerCase())} />
          </label>
          <p className="hint">Lowercase letters, digits, dashes, underscores and dots. It lives in <code>.projects/{name.trim() || '<name>'}</code>.</p>
          <p className="hint">The builder proposes a tech stack from your first message; nothing runs until you approve it.</p>
          {error && <p role="alert" className="error-text">{error}</p>}
          <div className="dialog-buttons">
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" className="primary" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create'}</button>
          </div>
        </form>
      </dialog>
    </>
  );
}

/**
 * The Import project dialog: a GitHub address or the full path of a folder. As you type, the host says what it
 * will do (clone or copy) and suggests a name.
 */
function ImportProject({ onImported, openRef }: { onImported: (name: string) => void; openRef: RefObject<(() => void) | null> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [info, setInfo] = useState<ImportSourceInfo | undefined>();
  const [checkError, setCheckError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  openRef.current = () => {
    setSource(''); setName(''); setNameEdited(false); setInfo(undefined); setCheckError(''); setError('');
    dialog.current?.showModal();
  };

  useEffect(() => {
    const s = source.trim();
    if (!s) { setInfo(undefined); setCheckError(''); return; }
    let live = true;
    const t = setTimeout(() => {
      get<ImportSourceInfo>(`/api/import/check?source=${encodeURIComponent(s)}`)
        .then(i => { if (!live) return; setInfo(i); setCheckError(''); if (!nameEdited) setName(i.name); })
        .catch(err => { if (!live) return; setInfo(undefined); setCheckError(err instanceof Error ? err.message : String(err)); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [source, nameEdited]);

  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const st = await post<{ name: string }>('/api/projects/import', { name: name.trim(), source: source.trim() });
      dialog.current?.close();
      onImported(st.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="new-project-dialog" aria-labelledby="import-project-title" onClick={e => { if (e.target === dialog.current && !busy) dialog.current?.close(); }}>
      <form onSubmit={run}>
        <h2 id="import-project-title">Import project</h2>
        <label>
          From
          <input autoFocus aria-label="Import from" placeholder="github.com/owner/repo or D:\code\my-app" value={source} onChange={e => setSource(e.target.value)} />
        </label>
        <p className="hint" role="status">
          {checkError ? <span className="error-text">{checkError}</span>
            : info ? <>{info.description}: <code>{info.label}</code></>
            : 'A GitHub address (or owner/repo), another https or git@ address, or the full path of a folder on this computer.'}
        </p>
        <label>
          Name
          <input aria-label="Imported project name" placeholder="for example my-app" value={name} onChange={e => { setName(e.target.value.toLowerCase()); setNameEdited(true); }} />
        </label>
        <p className="hint">
          A repository is cloned with its history and a folder is copied; the original is never changed.
          {info?.kind === 'repo' && ' Changes you have not committed there are not included.'}
          {info?.kind === 'remote' && ' A private repository needs git to be signed in already.'}
          {' '}The builder then works out the stack the code uses, and nothing runs until you approve it.
        </p>
        {error && <p role="alert" className="error-text">{error}</p>}
        <div className="dialog-buttons">
          <button type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={!info || !name.trim() || busy}>{busy ? 'Importing…' : 'Import'}</button>
        </div>
      </form>
    </dialog>
  );
}

export default function App() {
  const [project, setProject] = useHashProject();
  const host = useHost(project);
  const [apiFilter, setApiFilter] = useState<(ApiLogFilter & { label: string }) | undefined>();
  const s = host.state;
  const cols = useColumns();
  const panels = usePanelLayout(DEFAULT_LAYOUT);
  const openNewProject = useRef<(() => void) | null>(null);
  const openImport = useRef<(() => void) | null>(null);
  const proto = usePrototypeControls(s);

  useEffect(() => setApiFilter(undefined), [project]);

  async function deleteProject() {
    if (!project) return;
    if (!confirm(`Delete ${project}?\n\nIts folder moves to .projects/.deleted, so you can move it back if you change your mind.`)) return;
    try {
      await post(`/api/projects/${encodeURIComponent(project)}/delete`);
      location.hash = '';
    } catch (err) {
      alert(`Could not delete ${project}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const showApi = (c: Claim) => {
    if (!c.apiLogFilter) return;
    setApiFilter({ ...c.apiLogFilter, label: c.id });
    document.querySelector('.api-log')?.scrollIntoView({ behavior: 'smooth' });
  };

  const defs: Record<string, PanelDef> = s ? {
    conversation: { label: 'Conversation', grow: true, render: () => <Transcript state={s} /> },
    questions: {
      label: 'Builder questions',
      render: () => s.pendingQuestions.length > 0 ? <Questions project={s.name} questions={s.pendingQuestions} /> : null,
    },
    composer: {
      label: 'Message box',
      render: () => (
        <TextChannel
          onSubmit={async (text, channel) => { await post(`/api/projects/${s.name}/utterance`, { text, channel }); }}
          hint={s.phase === 'verifying' ? 'Your message will be built after every claim has a verdict.'
            : BUSY.includes(s.phase) ? 'Your message will be built when the current step finishes.' : undefined}
        />
      ),
    },
    'builder-log': { label: 'Builder log', render: () => <BuilderLog lines={host.progress} /> },
    prototype: { label: 'Prototype', grow: true, render: () => <PrototypeFrame output={host.output} state={s} reloadToken={host.reloadToken} controls={proto} /> },
    repair: { label: 'Repair review', render: () => s.pendingRepair ? <RepairReview state={s} /> : null },
    claims: { label: 'Claims', render: () => <Claims state={s} onShowApi={showApi} /> },
    tests: { label: 'Tests', render: () => <Tests state={s} /> },
    decisions: { label: 'Decisions', render: () => <Decisions state={s} /> },
    'api-log': { label: 'API log', render: () => <ApiLog entries={host.apiLog} filter={apiFilter} onClearFilter={() => setApiFilter(undefined)} /> },
  } : {};

  return (
    <div className="app">
      <header className="top">
        <div className="topbar">
          <div className="topbar-start">
            <h1 className="crumbs">
              <span className="app-name">VoiceDrivenDevelopment</span>
              {project && <><span className="crumb-sep" aria-hidden="true">/</span><span className="project-name" aria-label="Current project">{project}</span></>}
            </h1>
          </div>
          <NewProject onCreated={setProject} openRef={openNewProject} />
          <ImportProject onImported={setProject} openRef={openImport} />
          {project && s ? <ActivityBar state={s} progress={host.progress} /> : <span className="spacer" />}
          <div className="topbar-end">
            {s && (
              // Read by screen readers and the smoke test; the round steps and activity show the same visually.
              <span className="sr-only" role="status" aria-label="Phase">
                {PHASE_LABEL[s.phase]}{s.phaseDetail ? ` — ${s.phaseDetail}` : ''}
              </span>
            )}
            <HostNotice host={host.host} connected={host.connected} />
            {!host.connected && !host.host?.pendingRestart && <span className="phase phase-error">Host disconnected</span>}
            <SettingsMenu
              host={host.host}
              connected={host.connected}
              layout={!!(project && s)}
              projects={{ names: host.projects.map(p => p.name), current: project, onOpen: setProject, onCreate: () => openNewProject.current?.(), onImport: () => openImport.current?.(), onDelete: deleteProject }}
              actions={s ? prototypeMenuItems(proto, host.reload, !s.needsStack) : []}
            />
          </div>
        </div>
        {project && s && <RoundSteps phase={s.phase} failedPhase={s.failedPhase} />}
      </header>

      {!project && (
        <main className="welcome">
          <h2>Start by creating a project</h2>
          <p>Give it a short name. It lives in <code>.projects/&lt;name&gt;</code>. To open a project you already have, or to make another one later, use the cogwheel <strong>Settings</strong> menu at the top right.</p>
          <p className="welcome-buttons">
            <button type="button" className="primary" onClick={() => openNewProject.current?.()}>Create project</button>
            <button type="button" onClick={() => openImport.current?.()}>Import project</button>
          </p>
        </main>
      )}

      {project && !s && <main className="welcome"><p>Loading {project}…</p></main>}

      {project && s && (
        <>
          {s.phase === 'error' && (
            <div className="error-banner" role="alert">
              <pre>{s.lastError}</pre>
              <button type="button" onClick={() => post(`/api/projects/${s.name}/retry`).catch(() => {})}>Retry</button>
            </div>
          )}
          <main className="columns" style={cols.style}>
            <PanelColumn col="left" defs={defs} state={panels} />
            <ColumnSplitter index={0} {...cols} label="Resize the left and middle columns" />
            <PanelColumn col="middle" defs={defs} state={panels} />
            <ColumnSplitter index={1} {...cols} label="Resize the middle and right columns" />
            <PanelColumn col="right" defs={defs} state={panels} />
          </main>
        </>
      )}
    </div>
  );
}
