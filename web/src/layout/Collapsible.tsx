import { useEffect, useState, type ReactNode, type Ref } from 'react';

function stored(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

/**
 * A panel that folds to its heading with a chevron, like the Builder log. Whether it is open is remembered
 * in this browser. `openOn` unfolds it whenever that value changes to something truthy (a new claim to check,
 * a filter set from elsewhere), so something that needs you never hides in a folded panel.
 * The <details> is the panel itself, so the layout's folded-panel rules (no height, no resize handle) apply.
 */
export function CollapsiblePanel({ id, title, badge, className, defaultOpen = true, openOn, panelRef, children }: {
  id: string;
  title: ReactNode;
  /** Shown next to the title, open or folded (counts, results). */
  badge?: ReactNode;
  className?: string;
  defaultOpen?: boolean;
  openOn?: unknown;
  panelRef?: Ref<HTMLDetailsElement>;
  children: ReactNode;
}) {
  const key = `tdd.panel.${id}.open`;
  const [open, setOpen] = useState(() => stored(key, defaultOpen));
  const toggle = (next: boolean) => {
    if (next === open) return;
    setOpen(next);
    try { localStorage.setItem(key, next ? '1' : '0'); } catch { /* storage unavailable */ }
  };
  useEffect(() => { if (openOn) toggle(true); }, [openOn]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = typeof title === 'string' ? title : id;
  return (
    <details ref={panelRef} className={`panel collapsible ${className ?? ''}`} open={open} onToggle={e => toggle(e.currentTarget.open)} role="region" aria-label={label}>
      <summary>
        <h2>{title}</h2>
        {badge}
        <span className="chevron" aria-hidden="true" />
      </summary>
      <div className="collapsible-body">{children}</div>
    </details>
  );
}
