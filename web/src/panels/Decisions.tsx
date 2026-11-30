import type { Decision, ProjectState } from '@tdd/shared';
import { post } from '../api.ts';
import { CollapsiblePanel } from '../layout/Collapsible.tsx';

const GROUPS: { kind: Decision['kind']; title: string }[] = [
  { kind: 'requirement', title: 'Requirements' },
  { kind: 'constraint', title: 'Constraints' },
  { kind: 'assumption', title: 'Assumptions (the builder decided; revoke if wrong)' },
  { kind: 'rejection', title: 'Rejected' },
];

export function Decisions({ state }: { state: ProjectState }) {
  const all = Object.values(state.decisions).sort((a, b) => a.id.localeCompare(b.id));
  return (
    <CollapsiblePanel id="decisions" title="Decisions" className="decisions"
      badge={all.length > 0 && <span className="count">{all.length}</span>}>
      {all.length === 0 && <p className="empty">Your answers, rejections and the builder's assumptions are recorded here.</p>}
      {GROUPS.map(g => {
        const items = all.filter(d => d.kind === g.kind);
        if (!items.length) return null;
        return (
          <div key={g.kind}>
            <h3>{g.title}</h3>
            <ul aria-label={g.title}>
              {items.map(d => (
                <li key={d.id} className={d.status === 'revoked' ? 'revoked' : ''}>
                  <strong>{d.id}</strong> {d.text} {d.status === 'revoked' && <em>(revoked)</em>}
                  {d.status === 'active' && (d.kind === 'assumption' || d.kind === 'constraint') && (
                    <button type="button" className="link" onClick={() => post(`/api/projects/${state.name}/decisions/${d.id}/revoke`)}>Revoke {d.id}</button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      <a href={`/api/projects/${state.name}/decisions`} target="_blank" rel="noreferrer">Open DECISIONS.md</a>
    </CollapsiblePanel>
  );
}
