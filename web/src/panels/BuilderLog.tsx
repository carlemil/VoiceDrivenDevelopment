import { useEffect, useRef, useState } from 'react';
import type { ProgressLine } from '@tdd/shared';

export function BuilderLog({ lines }: { lines: (ProgressLine & { runId: string })[] }) {
  const box = useRef<HTMLOListElement>(null);
  // Folded by default; the choice is remembered in this browser.
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('tdd.builderLog.open') === '1'; } catch { return false; } });
  useEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    el.scrollTop = el.scrollHeight;
    // When the panel has been given a height, the panel itself scrolls instead of the list.
    const panel = el.closest('details');
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [lines.length, open]);
  const toggle = (next: boolean) => {
    setOpen(next);
    try { localStorage.setItem('tdd.builderLog.open', next ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  return (
    <details className="panel builder-log" open={open} onToggle={e => toggle(e.currentTarget.open)}>
      <summary>
        <h2>Builder log</h2>
        <span className="chevron" aria-hidden="true" />
        {!open && lines.length > 0 && <span className="count">{lines.length} line{lines.length === 1 ? '' : 's'}</span>}
      </summary>
      <ol ref={box} aria-label="Builder log lines">
        {lines.length === 0 && <li className="empty">What the builder and the host are doing shows up here.</li>}
        {lines.map((l, i) => (
          <li key={i} className={`line line-${l.type}`}>
            <time>{l.ts.slice(11, 19)}</time> {l.text}
          </li>
        ))}
      </ol>
    </details>
  );
}
