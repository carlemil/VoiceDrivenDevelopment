// Which panel sits in which column, in what order. Panels are dragged by the grip on top of them (see Pane)
// and dropped between other panels, in any column. The order is remembered in this browser.
import { useCallback, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Pane, usePersisted, type PaneMove } from './Resize.tsx';

export const COLUMNS = ['left', 'middle', 'right'] as const;
export type ColumnId = (typeof COLUMNS)[number];
export type PanelLayout = Record<ColumnId, string[]>;

export interface PanelDef {
  label: string;
  /** Fills the free space of its column until given a height. */
  grow?: boolean;
  /** null when the panel has nothing to show right now (it keeps its place). */
  render: () => ReactNode | null;
}

/** Saved order, with panels it does not know dropped and new panels added to their default column. */
function merge(saved: PanelLayout | undefined, defaults: PanelLayout): PanelLayout {
  if (!saved) return defaults;
  const known = new Set(COLUMNS.flatMap(c => defaults[c]));
  const seen = new Set<string>();
  const out = {} as PanelLayout;
  for (const c of COLUMNS) {
    out[c] = (Array.isArray(saved[c]) ? saved[c] : []).filter(id => known.has(id) && !seen.has(id) && seen.add(id));
  }
  for (const c of COLUMNS) for (const id of defaults[c]) if (!seen.has(id)) out[c].push(id);
  return out;
}

/** The layout plus the drag state shared by all columns. */
export function usePanelLayout(defaults: PanelLayout) {
  const [saved, setSaved] = usePersisted<PanelLayout | undefined>('tdd.layout.order', undefined);
  const layout = useMemo(() => merge(saved, defaults), [saved, defaults]);
  const [dragging, setDragging] = useState<string>();
  const [marker, setMarker] = useState<{ col: ColumnId; before: string | null }>();

  /** Puts `id` in column `col`, just before `before` (or at the end). */
  const place = useCallback((id: string, col: ColumnId, before: string | null) => {
    if (before === id) return;
    const next = {} as PanelLayout;
    for (const c of COLUMNS) next[c] = layout[c].filter(x => x !== id);
    const at = before === null ? -1 : next[col].indexOf(before);
    if (at < 0) next[col].push(id);
    else next[col].splice(at, 0, id);
    setSaved(next);
    // Keep the keyboard focus on the moved panel's grip, also when it moved to another column.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-pane="${id}"] > .pane-grip`)?.focus());
  }, [layout, setSaved]);

  const move: PaneMove = {
    onDragStart: id => { setDragging(id); document.body.classList.add('moving-pane'); },
    onDragEnd: () => { setDragging(undefined); setMarker(undefined); document.body.classList.remove('moving-pane'); },
    onKey: (id, key) => {
      const col = COLUMNS.find(c => layout[c].includes(id))!;
      const ids = layout[col];
      const i = ids.indexOf(id);
      if (key === 'up' && i > 0) place(id, col, ids[i - 1]);
      if (key === 'down' && i < ids.length - 1) place(id, col, ids[i + 2] ?? null);
      const ci = COLUMNS.indexOf(col) + (key === 'left' ? -1 : key === 'right' ? 1 : 0);
      if ((key === 'left' || key === 'right') && ci >= 0 && ci < COLUMNS.length) place(id, COLUMNS[ci], null);
    },
  };

  return { layout, dragging, marker, setMarker, place, move, reset: () => setSaved(undefined) };
}

/** Where in this column the pointer would drop: before the first visible pane whose middle is below it. */
function dropTarget(e: DragEvent<HTMLElement>, dragging: string): string | null {
  const panes = [...e.currentTarget.querySelectorAll<HTMLElement>(':scope > .pane[data-pane]')];
  for (const el of panes) {
    const id = el.dataset.pane!;
    if (id === dragging) continue;
    const r = el.getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) return id;
  }
  return null;
}

export function PanelColumn({ col, defs, state, top }: {
  col: ColumnId;
  defs: Record<string, PanelDef>;
  state: ReturnType<typeof usePanelLayout>;
  /** Fixed content above the panels (for example the round steps). */
  top?: ReactNode;
}) {
  const { layout, dragging, marker, setMarker, place, move } = state;
  const ids = layout[col];
  const visible = ids.filter(id => defs[id]);
  const rendered = visible.map(id => ({ id, node: defs[id].render() })).filter(p => p.node !== null);

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const before = dropTarget(e, dragging);
    if (marker?.col !== col || marker.before !== before) setMarker({ col, before });
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const id = e.dataTransfer.getData('text/x-tdd-pane') || dragging;
    if (!id) return;
    e.preventDefault();
    place(id, col, dropTarget(e, id));
    move.onDragEnd();
  };
  const markerHere = (before: string | null) => dragging && marker?.col === col && marker.before === before
    ? <div className="drop-marker" aria-hidden="true" key={`marker-${before ?? 'end'}`} /> : null;

  return (
    <div className={`col ${col}${dragging ? ' col-droppable' : ''}`} onDragOver={onDragOver} onDrop={onDrop}>
      {top}
      {rendered.map(({ id, node }) => [
        markerHere(id),
        <Pane key={id} id={id} label={defs[id].label} grow={defs[id].grow} move={move}>{node}</Pane>,
      ])}
      {markerHere(null)}
      {rendered.length === 0 && <p className="col-empty">Drag a panel here</p>}
    </div>
  );
}
