import type { ApiLogEntry, ApiLogFilter } from '@tdd/shared';
import { CollapsiblePanel } from '../layout/Collapsible.tsx';

function matches(e: ApiLogEntry, f?: ApiLogFilter & { label: string }) {
  if (!f) return true;
  const re = new RegExp('^' + f.pathPattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '(\\?.*)?$');
  return e.method.toUpperCase() === f.method.toUpperCase() && re.test(e.path);
}

const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));

export function ApiLog({ entries, filter, onClearFilter }: { entries: ApiLogEntry[]; filter?: ApiLogFilter & { label: string }; onClearFilter: () => void }) {
  const rows = entries.filter(e => matches(e, filter)).slice(-200).reverse();
  return (
    <CollapsiblePanel id="api-log" title="API log" className="api-log" openOn={filter && `${filter.method} ${filter.pathPattern}`}
      badge={entries.length > 0 && <span className="count">{entries.length} request{entries.length === 1 ? '' : 's'}</span>}>
      <p className="hint">Every request the prototype's frontend makes to its hidden backend.</p>
      {filter && (
        <div className="filter" role="status">
          Showing {filter.method} {filter.pathPattern} ({filter.label})
          <button type="button" className="link" onClick={onClearFilter}>Clear filter</button>
        </div>
      )}
      {rows.length === 0 && <p className="empty">No requests yet.</p>}
      <ul className="api-rows" aria-label="API requests">
        {rows.map(e => (
          <li key={e.reqId + e.ts}>
            <details>
              <summary>
                <span className="method">{e.method}</span> <span className="path">{e.path}</span>{' '}
                <span className={`badge ${e.status >= 400 ? 'test-failed' : 'test-passed'}`}>{e.status}</span>{' '}
                <span className="ms">{e.ms} ms</span>
              </summary>
              {e.reqBody !== undefined && <><div className="label">Request</div><pre>{show(e.reqBody)}</pre></>}
              {e.resBody !== undefined && <><div className="label">Response</div><pre>{show(e.resBody)}</pre></>}
            </details>
          </li>
        ))}
      </ul>
    </CollapsiblePanel>
  );
}
