import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ResizeHandle } from './ResizeHandle';
import { computeTileRows } from '../lib/tile-layout';

// ── Tiled agent view ──────────────────────────────────────────────────
//
// Renders a grid of tiles, each with a header and an EMPTY body div (the
// "slot"). The grid never owns terminals: TerminalPane and
// ParallelAgentTerminal reparent their existing xterm DOM elements into the
// slots reported via `onSlotsChange`, so scrollback / PTY / flow control are
// untouched. React renders no children into a slot body, so the foreign
// children never confuse reconciliation.

export interface TileInfo {
  key: string;
  title: string;
  subtitle?: string;
  iconSrc?: string;
  statusColor: string;
  statusLabel: string;
}

interface TiledGridProps {
  tiles: TileInfo[];
  focusedKey: string | null;
  maximizedKey: string | null;
  onFocusTile: (key: string) => void;
  onCloseTile: (key: string) => void;
  onToggleMaximize: (key: string) => void;
  onSlotsChange: (slots: Map<string, HTMLDivElement>) => void;
  /** Split view: the grid is the LEFT pane at this width % (negative flex
   * order puts it ahead of the resize handle and the right overlay).
   * Null = the grid fills the area. */
  splitWidth?: number | null;
}

// Minimum cell size while dragging a divider. Kept above the terminals'
// 100×60 px fit floor (header included) so a settled tile always fits.
const MIN_CELL_W = 160;
const MIN_CELL_H = 100;

function equalSizes(rows: number[]): { rowSizes: number[]; colSizes: number[][] } {
  return {
    rowSizes: rows.map(() => 100 / rows.length),
    colSizes: rows.map((cols) => Array.from({ length: cols }, () => 100 / cols)),
  };
}

/** Move `deltaPct` from weight j+1 to weight j, keeping both ≥ minPct. */
function shiftWeights(weights: number[], j: number, deltaPct: number, minPct: number): number[] {
  const a = weights[j];
  const b = weights[j + 1];
  if (a + b < 2 * minPct) return weights; // container too small to honor the minimum
  let d = deltaPct;
  if (a + d < minPct) d = minPct - a;
  if (b - d < minPct) d = b - minPct;
  if (d === 0) return weights;
  const next = [...weights];
  next[j] = a + d;
  next[j + 1] = b - d;
  return next;
}

export function TiledGrid({
  tiles,
  focusedKey,
  maximizedKey,
  onFocusTile,
  onCloseTile,
  onToggleMaximize,
  onSlotsChange,
  splitWidth = null,
}: TiledGridProps) {
  const rows = computeTileRows(tiles.length);
  const rowsSig = rows.join(',');
  const [sizes, setSizes] = useState(() => equalSizes(rows));
  const sizesSigRef = useRef(rowsSig);
  // Reset to equal sizes whenever the row/column structure changes.
  if (sizesSigRef.current !== rowsSig) {
    sizesSigRef.current = rowsSig;
    setSizes(equalSizes(rows));
  }
  // Guard against a render where sizes haven't caught up with rows yet.
  const sizesValid = sizes.rowSizes.length === rows.length
    && rows.every((c, i) => sizes.colSizes[i]?.length === c);
  const { rowSizes, colSizes } = sizesValid ? sizes : equalSizes(rows);

  const gridRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  // ── Slot registry ──
  const slotsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const onSlotsChangeRef = useRef(onSlotsChange);
  onSlotsChangeRef.current = onSlotsChange;
  const setSlot = useCallback((key: string, el: HTMLDivElement | null) => {
    if (el) slotsRef.current.set(key, el);
    else slotsRef.current.delete(key);
  }, []);
  const keysSig = tiles.map((t) => t.key).join('\n');
  useLayoutEffect(() => {
    onSlotsChangeRef.current(new Map(slotsRef.current));
  }, [keysSig]);
  useEffect(() => () => onSlotsChangeRef.current(new Map()), []);

  // Drags are computed from the sizes at drag start plus the TOTAL cursor
  // travel, so a divider clamped at the minimum keeps tracking the cursor
  // (per-move deltas would lose the clamped part).
  const sizesRef = useRef({ rowSizes, colSizes });
  sizesRef.current = { rowSizes, colSizes };
  const dragRef = useRef<{ id: string; base: number[]; total: number } | null>(null);
  const beginDrag = (id: string, base: number[], deltaPx: number) => {
    if (!dragRef.current || dragRef.current.id !== id) dragRef.current = { id, base, total: 0 };
    dragRef.current.total += deltaPx;
    return dragRef.current;
  };
  const endDrag = useCallback(() => { dragRef.current = null; }, []);

  const resizeRow = useCallback((r: number, deltaPx: number) => {
    const h = gridRef.current?.clientHeight ?? 0;
    if (h <= 0) return;
    const d = beginDrag(`r${r}`, sizesRef.current.rowSizes, deltaPx);
    const rowSizesNext = shiftWeights(d.base, r, (d.total / h) * 100, (MIN_CELL_H / h) * 100);
    setSizes((prev) => ({ ...prev, rowSizes: rowSizesNext }));
  }, []);

  const resizeCol = useCallback((r: number, c: number, deltaPx: number) => {
    const w = rowRefs.current[r]?.clientWidth ?? 0;
    if (w <= 0) return;
    const d = beginDrag(`c${r}:${c}`, sizesRef.current.colSizes[r], deltaPx);
    const rowNext = shiftWeights(d.base, c, (d.total / w) * 100, (MIN_CELL_W / w) * 100);
    setSizes((prev) => {
      const colSizesNext = [...prev.colSizes];
      colSizesNext[r] = rowNext;
      return { ...prev, colSizes: colSizesNext };
    });
  }, []);

  // Split the flat tile list into rows.
  const tileRows: TileInfo[][] = [];
  let idx = 0;
  for (const cols of rows) {
    tileRows.push(tiles.slice(idx, idx + cols));
    idx += cols;
  }
  const maxRow = maximizedKey ? tileRows.findIndex((row) => row.some((t) => t.key === maximizedKey)) : -1;
  const isMax = maxRow !== -1;

  return (
    <div
      className="tiled-grid"
      ref={gridRef}
      style={splitWidth != null ? { flex: `0 0 ${splitWidth}%`, order: -2 } : undefined}
    >
      {tileRows.map((row, r) => {
        const rowHidden = isMax && r !== maxRow;
        return [
          r > 0 && !isMax && (
            <ResizeHandle key={`rh-${r}`} direction="vertical" onResize={(d) => resizeRow(r - 1, d)} onResizeEnd={endDrag} />
          ),
          <div
            key={`row-${r}`}
            className="tiled-row"
            ref={(el) => { rowRefs.current[r] = el; }}
            style={{ flex: isMax ? (rowHidden ? '0 0 0' : '1 1 0') : `${rowSizes[r]} 1 0`, display: rowHidden ? 'none' : 'flex' }}
          >
            {row.map((tile, c) => {
              const cellHidden = isMax && tile.key !== maximizedKey;
              const focused = tile.key === focusedKey;
              return [
                c > 0 && !isMax && (
                  <ResizeHandle key={`ch-${tile.key}`} direction="horizontal" onResize={(d) => resizeCol(r, c - 1, d)} onResizeEnd={endDrag} />
                ),
                <div
                  key={tile.key}
                  className={`tiled-cell${focused ? ' focused' : ''}`}
                  style={{ flex: isMax ? '1 1 0' : `${colSizes[r][c]} 1 0`, display: cellHidden ? 'none' : 'flex' }}
                  onMouseDown={() => { if (!focused) onFocusTile(tile.key); }}
                >
                  <div
                    className="tiled-cell-header"
                    onDoubleClick={() => onToggleMaximize(tile.key)}
                    title={tile.subtitle ? `${tile.title} — ${tile.subtitle}` : tile.title}
                  >
                    {tile.iconSrc
                      ? <img className="tiled-cell-icon" src={tile.iconSrc} alt="" />
                      : <span className="tiled-cell-icon tiled-cell-icon-empty" />}
                    <span className="tiled-cell-dot" style={{ backgroundColor: tile.statusColor }} title={tile.statusLabel} />
                    <span className="tiled-cell-title">{tile.title}</span>
                    {tile.subtitle && <span className="tiled-cell-subtitle">{tile.subtitle}</span>}
                    <span className="tiled-cell-spacer" />
                    <button
                      className="tiled-cell-btn"
                      title={isMax ? 'Restore grid' : 'Maximize tile'}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => onToggleMaximize(tile.key)}
                    >
                      {isMax ? (
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}><rect x="2" y="5" width="9" height="9" rx="1" /><path d="M5 5V2h9v9h-3" /></svg>
                      ) : (
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}><rect x="2.5" y="2.5" width="11" height="11" rx="1" /></svg>
                      )}
                    </button>
                    <button
                      className="tiled-cell-btn"
                      title="Remove from tiled view"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => onCloseTile(tile.key)}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
                    </button>
                  </div>
                  <div className="tiled-cell-body" ref={(el) => setSlot(tile.key, el)} />
                </div>,
              ];
            })}
          </div>,
        ];
      })}
    </div>
  );
}
