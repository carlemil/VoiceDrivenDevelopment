// Drag handles for the layout: splitters between the three columns, and a handle under each panel to set its
// height. Sizes are remembered in this browser; double-click a handle to go back to the automatic size.
import { useCallback, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage unavailable: sizes just are not remembered */ }
}

/** Forgets every remembered size and panel position, then reloads so all panels pick up their defaults. */
export function resetLayout() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('tdd.layout.')) localStorage.removeItem(key);
  } catch { /* storage unavailable: nothing was remembered */ }
  location.reload();
}

/** State that survives reloads, per browser. */
export function usePersisted<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => load(key, fallback));
  const set = useCallback((next: T) => { setV(next); save(key, next); }, [key]);
  return [v, set];
}

/**
 * Runs a pointer drag on a handle. Iframes swallow pointer events, so while dragging the body gets a class
 * that makes them ignore the pointer (see .resizing in styles.css).
 */
function startDrag(e: PointerEvent<HTMLElement>, onMove: (dx: number, dy: number) => void, cursor: string) {
  if (e.button !== 0) return;
  e.preventDefault();
  const handle = e.currentTarget;
  const x0 = e.clientX, y0 = e.clientY;
  handle.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  document.body.style.cursor = cursor;
  const move = (ev: globalThis.PointerEvent) => onMove(ev.clientX - x0, ev.clientY - y0);
  const up = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    document.body.classList.remove('resizing');
    document.body.style.cursor = '';
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
}

// ---------- columns ----------

export type ColumnSizes = [number, number, number];
const DEFAULT_COLUMNS: ColumnSizes = [1, 1.6, 1.1];
const MIN_COLUMN_PX = 240;

/** Column widths as fr weights, plus the grid template that places a splitter between each pair. */
export function useColumns() {
  const [sizes, setSizes] = usePersisted<ColumnSizes>('tdd.layout.columns', DEFAULT_COLUMNS);
  const style: CSSProperties = {
    gridTemplateColumns: sizes.map(s => `minmax(${MIN_COLUMN_PX}px, ${s}fr)`).join(' 6px '),
  };
  return { sizes, setSizes, style, reset: () => setSizes(DEFAULT_COLUMNS) };
}

/** Vertical bar between column `index` and `index + 1`. */
export function ColumnSplitter({ index, sizes, setSizes, reset, label }: {
  index: 0 | 1; sizes: ColumnSizes; setSizes: (s: ColumnSizes) => void; reset: () => void; label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shift = (px: number, base: ColumnSizes, total: number) => {
    // Move weight between the two neighbours only, keeping each at least MIN_COLUMN_PX wide.
    const sum = base[0] + base[1] + base[2];
    const perPx = sum / total;
    const pair = base[index] + base[index + 1];
    const minW = MIN_COLUMN_PX * perPx;
    const left = Math.min(pair - minW, Math.max(minW, base[index] + px * perPx));
    const next = [...base] as ColumnSizes;
    next[index] = left;
    next[index + 1] = pair - left;
    setSizes(next);
  };
  const total = () => (ref.current?.parentElement?.getBoundingClientRect().width ?? 1200) - 12;
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const base = sizes, t = total();
    startDrag(e, dx => shift(dx, base, t), 'col-resize');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      shift((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 80 : 20), sizes, total());
    }
  };
  const share = Math.round((sizes[index] / (sizes[0] + sizes[1] + sizes[2])) * 100);
  return (
    <div
      ref={ref}
      className="col-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={share}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={onPointerDown}
      onDoubleClick={reset}
      onKeyDown={onKeyDown}
    />
  );
}

// ---------- panels ----------

const MIN_PANE_PX = 60;

/** How a pane can be moved: dragged by its grip, or with the arrow keys while the grip has focus. */
export interface PaneMove {
  onDragStart: (id: string) => void;
  onDragEnd: () => void;
  /** Arrow key on the grip: up/down within the column, left/right to the neighbouring column. */
  onKey: (id: string, key: 'up' | 'down' | 'left' | 'right') => void;
}

const ARROWS: Record<string, 'up' | 'down' | 'left' | 'right'> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

/**
 * Wraps one panel: a grip on top to drag it somewhere else, and a handle under it that sets its height.
 * `grow` panels fill the free space of their column until you give them a height.
 */
export function Pane({ id, grow, children, label, move }: { id: string; grow?: boolean; children: ReactNode; label: string; move?: PaneMove }) {
  const [height, setHeight] = usePersisted<number | undefined>(`tdd.layout.pane.${id}`, undefined);
  const box = useRef<HTMLDivElement>(null);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const h0 = box.current?.getBoundingClientRect().height ?? 200;
    startDrag(e, (_dx, dy) => setHeight(Math.max(MIN_PANE_PX, Math.round(h0 + dy))), 'row-resize');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const h0 = height ?? box.current?.getBoundingClientRect().height ?? 200;
      setHeight(Math.max(MIN_PANE_PX, Math.round(h0 + (e.key === 'ArrowUp' ? -1 : 1) * (e.shiftKey ? 80 : 20))));
    }
  };
  const cls = ['pane', grow && 'pane-grow', height !== undefined && 'pane-sized'].filter(Boolean).join(' ');
  return (
    <div className={cls} data-pane={id}>
      {move && (
        <div
          className="pane-grip"
          role="button"
          aria-label={`Move ${label}`}
          aria-roledescription="drag handle"
          tabIndex={0}
          title="Drag to move this panel (or use the arrow keys)."
          draggable
          onDragStart={e => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/x-tdd-pane', id);
            const pane = e.currentTarget.parentElement;
            if (pane) e.dataTransfer.setDragImage(pane, Math.min(pane.offsetWidth / 2, 120), 12);
            move.onDragStart(id);
          }}
          onDragEnd={move.onDragEnd}
          onKeyDown={e => {
            const k = ARROWS[e.key];
            if (k) { e.preventDefault(); move.onKey(id, k); }
          }}
        />
      )}
      <div ref={box} className="pane-body" style={height !== undefined ? { height } : undefined}>{children}</div>
      <div
        className="pane-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Resize ${label}`}
        tabIndex={0}
        title="Drag to resize. Double-click to reset."
        onPointerDown={onPointerDown}
        onDoubleClick={() => setHeight(undefined)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
