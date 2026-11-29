import { useEffect, useRef } from 'react';
import type { ProgressLine } from '@tdd/shared';

export function BuilderLog({ lines }: { lines: (ProgressLine & { runId: string })[] }) {
  const box = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length]);
  return (
    <details className="panel builder-log" open>
      <summary><h2>Builder log</h2></summary>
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
