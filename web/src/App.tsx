import { useEffect, useState, type FormEvent } from 'react';
import { BUSY_PHASES as BUSY, type ApiLogFilter, type Claim, type Phase } from '@tdd/shared';
import { post, useHost } from './api.ts';
import { TextChannel } from './channels/TextChannel.tsx';
import { Questions, Transcript } from './panels/Transcript.tsx';
import { PrototypeFrame } from './panels/PrototypeFrame.tsx';
import { Claims } from './panels/Claims.tsx';
import { RepairReview, Tests } from './panels/Tests.tsx';
import { Decisions } from './panels/Decisions.tsx';
import { ApiLog } from './panels/ApiLog.tsx';
import { BuilderLog } from './panels/BuilderLog.tsx';
import { ActivityBar, RoundSteps } from './panels/ActivityBar.tsx';
import { HostControl } from './panels/HostControl.tsx';

const PHASE_LABEL: Record<Phase, string> = {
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

function NewProject({ onCreated }: { onCreated: (name: string) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await post('/api/projects', { name: name.trim() });
      onCreated(name.trim());
      setName('');
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="new-project" onSubmit={create}>
      <input aria-label="New project name" placeholder="new-project-name" value={name} onChange={e => setName(e.target.value.toLowerCase())} />
      <button type="submit" disabled={!name.trim() || busy}>Create project</button>
      {error && <span role="alert" className="error-text">{error}</span>}
    </form>
  );
}

export default function App() {
  const [project, setProject] = useHashProject();
  const host = useHost(project);
  const [apiFilter, setApiFilter] = useState<(ApiLogFilter & { label: string }) | undefined>();
  const s = host.state;

  useEffect(() => setApiFilter(undefined), [project]);

  const showApi = (c: Claim) => {
    if (!c.apiLogFilter) return;
    setApiFilter({ ...c.apiLogFilter, label: c.id });
    document.querySelector('.api-log')?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="app">
      <header className="topbar">
        <h1>TalkDrivenDevelopment</h1>
        <label className="picker">
          Project
          <select aria-label="Project" value={project ?? ''} onChange={e => setProject(e.target.value)}>
            <option value="" disabled>Choose…</option>
            {host.projects.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
          </select>
        </label>
        <NewProject onCreated={setProject} />
        <span className="spacer" />
        {s && (
          <span className={`phase phase-${s.phase}`} role="status" aria-label="Phase">
            {BUSY.includes(s.phase) && <span className="spinner" aria-hidden="true" />}
            {PHASE_LABEL[s.phase]}{s.phaseDetail ? ` — ${s.phaseDetail}` : ''}
            {s.queuedUtterances > 0 && !BUSY.includes(s.phase) && s.phase !== 'idle' ? ` · ${s.queuedUtterances} queued` : ''}
          </span>
        )}
        <HostControl host={host.host} connected={host.connected} />
        {!host.connected && !host.host?.pendingRestart && <span className="phase phase-error">Host disconnected</span>}
      </header>

      {!project && (
        <main className="welcome">
          <h2>Start by creating a project</h2>
          <p>Give it a short name (lowercase letters, digits, dashes). It lives in <code>.projects/&lt;name&gt;</code>.</p>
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
          <ActivityBar state={s} progress={host.progress} />
          <main className="columns">
            <div className="col left">
              <Transcript state={s} />
              {s.pendingQuestions.length > 0 && <Questions project={s.name} questions={s.pendingQuestions} />}
              <TextChannel
                onSubmit={async (text, channel) => { await post(`/api/projects/${s.name}/utterance`, { text, channel }); }}
                hint={s.phase === 'verifying' ? 'Your message will be built after every claim has a verdict.'
                  : BUSY.includes(s.phase) ? 'Your message will be built when the current step finishes.' : undefined}
              />
              <BuilderLog lines={host.progress} />
            </div>
            <div className="col middle">
              <RoundSteps phase={s.phase} failedPhase={s.failedPhase} />
              <PrototypeFrame state={s} reloadToken={host.reloadToken} onReload={host.reload} />
            </div>
            <div className="col right">
              <RepairReview state={s} />
              <Claims state={s} onShowApi={showApi} />
              <Tests state={s} />
              <Decisions state={s} />
              <ApiLog entries={host.apiLog} filter={apiFilter} onClearFilter={() => setApiFilter(undefined)} />
            </div>
          </main>
        </>
      )}
    </div>
  );
}
