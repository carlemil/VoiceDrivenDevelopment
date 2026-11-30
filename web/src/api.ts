import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiLogEntry, HostStatus, OutputLine, ProgressLine, ProjectState, ProjectSummary, WsMessage } from '@tdd/shared';

export async function post<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export interface Store {
  connected: boolean;
  projects: ProjectSummary[];
  state?: ProjectState;
  progress: (ProgressLine & { runId: string })[];
  apiLog: ApiLogEntry[];
  /** Output of the running program (stacks without a web preview). */
  output: OutputLine[];
  reloadToken: number;
  host?: HostStatus;
}

/** Live view of the host: project list over the websocket, plus the selected project's state, progress and API log. */
export function useHost(project: string | undefined) {
  const [store, setStore] = useState<Store>({ connected: false, projects: [], progress: [], apiLog: [], output: [], reloadToken: 0 });
  const projectRef = useRef(project);
  projectRef.current = project;
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    let ws: WebSocket | undefined;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => {
        setStore(s => ({ ...s, connected: true }));
        // After a host restart the server is a new process: catch up on everything missed while away.
        refreshRef.current().catch(() => {});
      };
      ws.onclose = () => {
        setStore(s => ({ ...s, connected: false }));
        if (!closed) retry = setTimeout(connect, 1000);
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as WsMessage;
        if (msg.kind === 'projects') return setStore(s => ({ ...s, projects: msg.projects }));
        if (msg.kind === 'host') return setStore(s => ({ ...s, host: msg.host }));
        if (msg.project !== projectRef.current) return;
        setStore(s => {
          switch (msg.kind) {
            case 'state': return { ...s, state: msg.state };
            case 'progress': return { ...s, progress: [...s.progress.slice(-400), { ...msg.line, runId: msg.runId }] };
            case 'api_log': return { ...s, apiLog: [...s.apiLog.slice(-500), msg.entry] };
            case 'output': return { ...s, output: [...s.output.slice(-500), msg.line] };
            case 'reload': return { ...s, reloadToken: s.reloadToken + 1 };
            default: return s;
          }
        });
      };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, []);

  const refresh = useCallback(async () => {
    if (!project) return;
    const [state, apiLog, output] = await Promise.all([
      get<ProjectState>(`/api/projects/${project}/state`),
      get<ApiLogEntry[]>(`/api/projects/${project}/api-log`),
      get<OutputLine[]>(`/api/projects/${project}/output`),
    ]);
    if (projectRef.current === project) setStore(s => ({ ...s, state, apiLog, output }));
  }, [project]);
  refreshRef.current = refresh;

  useEffect(() => {
    setStore(s => ({ ...s, state: undefined, progress: [], apiLog: [], output: [] }));
    refresh().catch(() => {});
    get<ProjectSummary[]>('/api/projects').then(projects => setStore(s => ({ ...s, projects }))).catch(() => {});
  }, [project, refresh]);

  const reload = useCallback(() => setStore(s => ({ ...s, reloadToken: s.reloadToken + 1 })), []);
  return { ...store, refresh, reload };
}
