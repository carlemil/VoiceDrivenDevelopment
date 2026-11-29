import { useState } from 'react';
import type { HostStatus } from '@tdd/shared';
import { post } from '../api.ts';

/** Auto-restart toggle plus a notice when a newer version of the host is waiting to be started. */
export function HostControl({ host, connected }: { host?: HostStatus; connected: boolean }) {
  const [error, setError] = useState('');
  if (!host?.canRestart) return null;
  const act = (path: string, body: unknown = {}) => post(path, body).then(() => setError('')).catch(e => setError(String(e instanceof Error ? e.message : e)));

  let notice: string | undefined;
  if (!connected && host.pendingRestart) notice = 'Restarting the host with the new version…';
  else if (host.pendingRestart && host.busyProjects.length) notice = `New host version — restarting when ${host.busyProjects.join(', ')} finish${host.busyProjects.length === 1 ? 'es' : ''} the current step`;
  else if (host.pendingRestart && !host.autoRestart) notice = 'New host version ready';

  return (
    <span className="host-control">
      {notice && (
        <span className="host-notice" role="status" aria-label="Host version" title={host.changedFiles.join('\n')}>
          {notice}
          {connected && host.pendingRestart && !host.autoRestart && !host.busyProjects.length && (
            <button type="button" onClick={() => act('/api/host/restart')}>Restart host</button>
          )}
        </span>
      )}
      <label className="toggle" title="Restart the host automatically whenever its code changes, as soon as no project is in the middle of a step.">
        <input
          type="checkbox"
          role="switch"
          aria-label="Auto-restart"
          checked={host.autoRestart}
          disabled={!connected}
          onChange={e => act('/api/host/auto-restart', { enabled: e.target.checked })}
        />
        Auto-restart
      </label>
      {error && <span role="alert" className="error-text">{error}</span>}
    </span>
  );
}
