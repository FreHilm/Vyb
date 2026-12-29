import { useEffect, useState, useRef, useCallback, useMemo, forwardRef, useImperativeHandle, memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import { EditorView, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view';
import { EditorState, EditorSelection, type Extension } from '@codemirror/state';
import { undo, redo } from '@codemirror/commands';
import { openSearchPanel, findNext } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { python } from '@codemirror/lang-python';
import { markdown } from '@codemirror/lang-markdown';
import { oneDark } from '@codemirror/theme-one-dark';
import { basicSetup } from 'codemirror';
import { unifiedMergeView, getChunks } from '@codemirror/merge';
import { EditMenuAction, FileEntry } from '../../shared/types';
import { FileIcon } from '../file-icons';
import { ResizeHandle } from './ResizeHandle';
import { MermaidBlock } from './MermaidBlock';
import { ExcalidrawEditor, type ExcalidrawEditorHandle } from './ExcalidrawEditor';
import { FileHistoryView } from './FileHistoryView';
import { ErrorBoundary } from './ErrorBoundary';
import { MonacoFileEditor, monacoLanguageForFile, type MonacoFileEditorHandle, type EditorStatusInfo } from './MonacoFileEditor';
import { setDefinitionSearchRoot } from '../lib/monaco-definitions';
import { openLink } from '../lib/open-link';
import { DocxViewer } from './DocxViewer';
import { ThreeWayFileEditor } from './ThreeWayFileEditor';
import { MonacoDiffEditor } from './MonacoDiffEditor';
import { toastError, toastInfo, errMessage } from '../lib/toast';

// Working directories we've already warned about being large/cloud-heavy,
// so the toast fires at most once per path per session (not on every
// Files-tab open or profile switch).
const warnedLargeDirs = new Set<string>();
import { blameGutter } from '../lib/blame-gutter';
import { stickyScroll } from '../lib/sticky-scroll';
import type { GitBlameLine } from '../../shared/types';

// Raw HTML in markdown (rehype-raw) is untrusted: a README from any cloned
// repo can carry it, and this window holds window.api. rehype-sanitize's
// default (GitHub-style) schema drops script, iframe, object, embed, form,
// srcdoc and on* attributes, and keeps the `language-*` classes on code that
// the mermaid routing relies on. Local image paths have no scheme, so they
// pass, and the img component rewrites them to local-file:// afterwards.

/** Imperative API exposed to the parent (App) for the quit-time "Save all"
 * action — flushes every dirty buffer in this explorer to disk. */
export interface FileExplorerHandle {
  saveAll: () => Promise<void>;
}

interface FileExplorerProps {
  workingDirectory: string;
  /** When true the explorer is rendered with `display: none` so its open
   * tabs + unsaved edits survive tab toggles and profile switches.
   * Also suppresses menu / pendingOpenPath wiring while hidden so an
   * inactive instance doesn't fight an active sibling for the menu state. */
  hidden?: boolean;
  /** External request to open a file in a tab — typically from a click on
   * a file link in the agent terminal. The `nonce` discriminates re-opens
   * of the same path so the effect re-runs. Optional `line` jumps the
   * CodeMirror caret to that 1-based line once the editor is mounted. */
  pendingOpenPath?: { path: string; nonce: number; line?: number } | null;
  onPendingOpenHandled?: () => void;
  /** T-045: run Prettier on every save when true. The explicit
   * Format Document action (toolbar / Shift+Alt+F) always works
   * regardless of this flag. */
  formatOnSave?: boolean;
  /** Strip trailing spaces/tabs from every line on save. */
  trimWhitespaceOnSave?: boolean;
  /** Ensure saved files end with a newline (matches CRLF/LF style). */
  finalNewlineOnSave?: boolean;
  /** T-046: include the sticky-scroll plugin in the editor. */
  stickyScroll?: boolean;
  /** Show dotfiles in the file tree. Filter happens renderer-side
   * so toggling is live — no IPC round-trip, no tree reload. */
  showHiddenFiles?: boolean;
  /** Controlled "show only git-changed files" toggle — owned by App.tsx
   * so the value can be persisted per-profile alongside the rest of the
   * pane state (`settings.openFunctionTabs[key].showChanged`). */
  showChangedOnly?: boolean;
  onShowChangedOnlyChange?: (next: boolean) => void;
  /** Tabs to restore on first mount. Consumed once — subsequent prop
   * changes don't re-open files. Use the `onTabsChange` callback to keep
   * the persisted snapshot in sync. */
  initialTabs?: { paths: string[]; activePath?: string };
  /** Fires whenever the open-tab list or active tab changes. App.tsx
   * persists the result to `settings.fileExplorerTabs[key]` so the same
   * tabs come back on next launch. */
  onTabsChange?: (paths: string[], activePath: string | null) => void;
  /** T-047: callback for Cmd+= / Cmd+- / Cmd+0. `delta === 0` is
   * the reset path; otherwise the value gets added to the current
   * setting and clamped to [8, 32] by the caller. */
  onAdjustEditorFontSize?: (delta: number) => void;
  /** Reports the basenames of files with unsaved edits whenever that set
   * changes. Drives the sidebar asterisk + the quit-time unsaved dialog. */
  /** Reports the ABSOLUTE paths of files with unsaved edits whenever the
   * set changes. Consumers display basenames where appropriate. */
  onDirtyChange?: (dirtyFilePaths: string[]) => void;
  /** Spike: which editor backs the plain file path. Defaults to
   * 'codemirror'. 'monaco' swaps the VS Code editor in for non-diff,
   * non-markdown files. See docs/MONACO_MIGRATION.md. */
  editorEngine?: 'codemirror' | 'monaco';
  /** Editor font size (px) — passed to Monaco; CodeMirror reads it
   * from the --cm-editor-font-size CSS var instead. */
  editorFontSize?: number;
  /** Context lines kept around each change when the Monaco diff's
   * "collapse unchanged lines" toggle is on. Default 6. */
  diffContextLines?: number;
  /** Docked width of the file tree (px). Persisted by App.tsx. */
  fileTreeWidth?: number;
  /** Auto-hide mode: the tree tucks behind the slim rail on the right edge
   * and slides out while the rail is hovered, so a narrow split pane can
   * give its whole width to the open file. Clicking the rail toggles it. */
  fileTreeAutoHide?: boolean;
  /** Persist tree layout changes (width after a drag, auto-hide toggle). */
  onFileTreeLayoutChange?: (patch: { fileTreeWidth?: number; fileTreeAutoHide?: boolean }) => void;
}

/** Tree width limits, and the drag width below which releasing the
 * handle switches the tree to auto-hide instead of clamping. */
const TREE_MIN_WIDTH = 140;
const TREE_MAX_WIDTH = 500;
const TREE_COLLAPSE_AT = 100;
/** Auto-hide hover delays: a short open delay so sweeping the pointer past
 * the rail doesn't flash the tree, a longer close delay so a brief
 * overshoot doesn't dismiss it. */
const TREE_PEEK_OPEN_MS = 120;
const TREE_PEEK_CLOSE_MS = 350;

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp']);
const MD_EXT = /\.mdx?$/i;
const EXCALIDRAW_EXT = /\.excalidraw$/i;

const EMPTY_EXCALIDRAW = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'vyb',
    elements: [],
    appState: { gridSize: null, viewBackgroundColor: '#ffffff' },
    files: {},
  },
  null,
  2,
);

function isImageFile(filename: string): boolean {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  return IMAGE_EXTENSIONS.has(ext);
}

function isMdFile(filename: string): boolean {
  return MD_EXT.test(filename);
}

/** PDFs render in Chromium's built-in PDF viewer via an iframe on the
 * local-file:// protocol — never loaded into a text editor. */
function isPdfFile(filename: string): boolean {
  return filename.split('.').pop()?.toLowerCase() === 'pdf';
}

/** Word documents render as Word-like pages via DocxViewer (docx-preview).
 * Only the modern zip-based format — legacy .doc is not renderable. */
function isDocxFile(filename: string): boolean {
  return filename.split('.').pop()?.toLowerCase() === 'docx';
}

function isExcalidrawFile(filename: string): boolean {
  return EXCALIDRAW_EXT.test(filename);
}

function getLanguageExtension(filename: string): Extension {
  const ext = filename.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'js':
    case 'jsx':
      return javascript({ jsx: true });
    case 'ts':
    case 'tsx':
      return javascript({ jsx: true, typescript: true });
    case 'json':
      return json();
    case 'css':
    case 'scss':
      return css();
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return html();
    case 'py':
      return python();
    case 'md':
    case 'mdx':
      return markdown();
    default:
      return [];
  }
}

function parentDir(filePath: string): string {
  return filePath.replace(/\/[^/]+$/, '');
}

// Normalize a path to forward slashes for comparison. Git always reports
// forward-slash paths, but the file tree's entry paths come from Node's
// `path.join`, which uses backslashes on Windows. Without normalizing both
// sides, git-decoration and "show changed only" lookups never match on
// Windows (mixed `C:\repo/src/foo.ts` keys vs `C:\repo\src\foo.ts` entries).
function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

// Scrollbar change ticks. Renders a fixed track on the editor's right
// edge with one green tick per added/changed chunk and one red tick per
// deletion, so the user can spot diffs at a glance and jump to them
// (clicking a tick scrolls the line into view). The plugin reads the
// merge state's chunk list via `getChunks` and no-ops outside merge
// mode — safe to include unconditionally alongside `unifiedMergeView`.
class ChangeMarkersView {
  dom: HTMLDivElement;
  view: EditorView;
  constructor(view: EditorView) {
    this.view = view;
    this.dom = document.createElement('div');
    this.dom.className = 'cm-change-markers';
    this.dom.addEventListener('click', this.onClick);
    view.dom.appendChild(this.dom);
    this.render();
  }
  onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    const lineAttr = target?.dataset?.line;
    if (!lineAttr) return;
    const startLine = Number(lineAttr);
    const doc = this.view.state.doc;
    if (!Number.isFinite(startLine) || startLine < 1 || startLine > doc.lines) return;

    // Look up the full chunk so we can decide whether to center it
    // (fits in viewport) or top-anchor with context above (larger
    // than the viewport). The marker only carries the start line.
    const result = getChunks(this.view.state);
    const startPos = doc.line(startLine).from;
    let endPos = startPos;
    if (result) {
      const chunk = result.chunks.find((c) => {
        const l = doc.lineAt(Math.min(c.fromB, doc.length)).number;
        return l === startLine;
      });
      if (chunk) endPos = Math.min(chunk.toB, doc.length);
    }

    // The sticky scope bar at the top of the editor (sticky-scroll
    // plugin) takes up roughly 3 line-heights. Leave that much extra
    // space so the change isn't hidden behind it when we anchor at the
    // top, and so a 1-line change centered still has context visible
    // around it. There's no public API to query the live sticky-bar
    // height, so we conservatively reserve 3 lines + a small pad.
    const lineHeight = this.view.defaultLineHeight;
    const viewportHeight = this.view.scrollDOM.clientHeight;
    const stickyBuffer = lineHeight * 3 + 8;
    const chunkLines = doc.lineAt(endPos).number - startLine + 1;
    const chunkPx = chunkLines * lineHeight;

    // Small/medium chunks (fit comfortably above the sticky bar) —
    // center vertically. Large chunks — anchor the chunk start a few
    // lines below the sticky bar so the change beginning is visible
    // with context above it and the rest scrolls down naturally.
    const fitsCentered = chunkPx < viewportHeight - stickyBuffer - lineHeight * 4;
    const scrollEffect = fitsCentered
      ? EditorView.scrollIntoView(startPos, { y: 'center' })
      : EditorView.scrollIntoView(startPos, { y: 'start', yMargin: stickyBuffer });

    this.view.dispatch({
      selection: { anchor: startPos },
      effects: scrollEffect,
    });
    this.view.focus();
  };
  update(u: ViewUpdate) {
    // Chunks only change with doc edits — selection/scroll updates
    // are noise here. The percentage layout survives viewport resize
    // unchanged, so no re-render needed for that either.
    if (u.docChanged) this.render();
  }
  render() {
    const result = getChunks(this.view.state);
    if (!result || !result.chunks.length) {
      this.dom.innerHTML = '';
      return;
    }
    const doc = this.view.state.doc;
    const totalLines = Math.max(1, doc.lines);
    const out: string[] = [];
    for (const chunk of result.chunks) {
      const fromB = Math.min(chunk.fromB, doc.length);
      const toB = Math.min(chunk.toB, doc.length);
      const startLine = doc.lineAt(fromB).number;
      const endLine = doc.lineAt(toB).number;
      const top = ((startLine - 1) / totalLines) * 100;
      const heightPct = Math.max(
        0.4,
        ((endLine - startLine + 1) / totalLines) * 100,
      );
      const hasInsert = chunk.fromB !== chunk.toB;
      const hasDelete = chunk.fromA !== chunk.toA;
      if (hasInsert) {
        out.push(
          `<div class="cm-change-marker cm-change-marker-add" data-line="${startLine}" style="top:${top}%;height:${heightPct}%"></div>`,
        );
      }
      if (hasDelete) {
        // Pure deletion has no extent in the current doc → render a
        // short fixed-height red tick at the deletion's surrounding
        // line so it's still visible / clickable.
        const delHeight = hasInsert ? heightPct : 0.6;
        out.push(
          `<div class="cm-change-marker cm-change-marker-del" data-line="${startLine}" style="top:${top}%;height:${delHeight}%"></div>`,
        );
      }
    }
    this.dom.innerHTML = out.join('');
  }
  destroy() {
    this.dom.removeEventListener('click', this.onClick);
    this.dom.remove();
  }
}

const changeMarkersPlugin = ViewPlugin.fromClass(ChangeMarkersView);

function fileName(filePath: string): string {
  return filePath.split('/').pop() || '';
}

// ── Tab type ─────────────────────────────────────────────────────

interface FileTab {
  path: string;
  name: string;
}

// ── Context Menu ─────────────────────────────────────────────────

interface ContextMenuProps {
  x: number;
  y: number;
  entry: FileEntry | null;
  clipboard: string | null;
  onClose: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onRename: () => void;
  onNewFile: () => void;
  onNewDir: () => void;
  onOpenNewTab: (() => void) | null;
  /** T-026: optional "Show history" callback. Only rendered for files
   * (not directories). Skipped when undefined so dirs / new-file
   * contexts don't see it. */
  onShowHistory: (() => void) | null;
  /** Reveal the entry in the OS file manager. Only present when there's an
   * entry (the empty-area menu has no target). */
  onShowInFinder: (() => void) | null;
}

function ContextMenu({ x, y, entry, clipboard, onClose, onCopy, onPaste, onDelete, onRename, onNewFile, onNewDir, onOpenNewTab, onShowHistory, onShowInFinder }: ContextMenuProps) {
  useEffect(() => {
    const handleClick = () => onClose();
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [onClose]);

  return (
    <div className="file-context-menu" style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
      {entry && !entry.isDirectory && onOpenNewTab && (
        <>
          <button className="file-ctx-item" onClick={onOpenNewTab}>
            <span className="file-ctx-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2h7v2h4v10H3V2zm1 1v11h9V5H9V3H4zm6 0v2h2l-2-2z" /></svg>
            </span>
            Open in New Tab
          </button>
          {onShowHistory && (
            <button className="file-ctx-item" onClick={onShowHistory}>
              <span className="file-ctx-icon">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="8" cy="8" r="6" />
                  <path d="M8 4v4l3 2" />
                </svg>
              </span>
              Show history
            </button>
          )}
          <div className="file-ctx-divider" />
        </>
      )}
      {entry && (
        <>
          <button className="file-ctx-item" onClick={onCopy}>
            <span className="file-ctx-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M5 1h6.5L14 3.5V11a1 1 0 01-1 1H5a1 1 0 01-1-1V2a1 1 0 011-1zm6 1v2h2M2 5v9a1 1 0 001 1h7" /></svg>
            </span>
            Copy
          </button>
          <button className="file-ctx-item" onClick={onRename}>
            <span className="file-ctx-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M11.5 1.5l3 3-9 9H2.5v-3l9-9zm-1 4l-7 7v1h1l7-7-1-1z" /></svg>
            </span>
            Rename
          </button>
          {onShowInFinder && (
            <button className="file-ctx-item" onClick={onShowInFinder}>
              <span className="file-ctx-icon">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
                  <path d="M2 6h12" />
                </svg>
              </span>
              Show in Finder
            </button>
          )}
          <button className="file-ctx-item file-ctx-danger" onClick={onDelete}>
            <span className="file-ctx-icon">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M5.5 1h5l.5.5V3h3.5v1H13l-.7 10.2a1 1 0 01-1 .8H4.7a1 1 0 01-1-.8L3 4h-.5V3H6V1.5l.5-.5zM6 3h4V2H6v1z" /></svg>
            </span>
            Delete
          </button>
          <div className="file-ctx-divider" />
        </>
      )}
      <button className="file-ctx-item" onClick={onPaste} disabled={!clipboard}>
        <span className="file-ctx-icon">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M10 1H6a1 1 0 00-1 1v1H3a1 1 0 00-1 1v10a1 1 0 001 1h10a1 1 0 001-1V4a1 1 0 00-1-1h-2V2a1 1 0 00-1-1zM6 2h4v1H6V2z" /></svg>
        </span>
        Paste
      </button>
      <div className="file-ctx-divider" />
      <button className="file-ctx-item" onClick={onNewFile}>
        <span className="file-ctx-icon">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M4 1h5l4 4v9a1 1 0 01-1 1H4a1 1 0 01-1-1V2a1 1 0 011-1zm4.5 0v3.5H12M7 8v4m-2-2h4" /></svg>
        </span>
        New File
      </button>
      <button className="file-ctx-item" onClick={onNewDir}>
        <span className="file-ctx-icon">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 3A1.5 1.5 0 013 1.5h3.3l1.2 1.5H13a1.5 1.5 0 011.5 1.5v8A1.5 1.5 0 0113 14H3a1.5 1.5 0 01-1.5-1.5V3zM7 7v4m-2-2h4" /></svg>
        </span>
        New Folder
      </button>
    </div>
  );
}

// ── Inline rename input ──────────────────────────────────────────

function InlineInput({ initialValue, onSubmit, onCancel }: {
  initialValue: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const dot = initialValue.lastIndexOf('.');
    if (dot > 0) {
      inputRef.current?.setSelectionRange(0, dot);
    } else {
      inputRef.current?.select();
    }
  }, [initialValue]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      const trimmed = value.trim();
      if (trimmed && trimmed !== initialValue) onSubmit(trimmed);
      else onCancel();
    } else if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      className="file-inline-input"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={onCancel}
    />
  );
}

// ── Inline create row ────────────────────────────────────────────
// The "name the new file/folder" input row. Shared by the tree root
// and FileTreeNode — creation INSIDE a subfolder renders it under that
// folder's row (previously it only existed at the root, so New File /
// New Folder from a subfolder's context menu silently did nothing).
function CreateInputRow({ type, paddingLeft, onSubmit, onCancel }: {
  type: 'file' | 'dir' | 'excalidraw' | 'md';
  paddingLeft: number;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  return (
    <div className="file-tree-item" style={{ paddingLeft }}>
      <FileIcon
        filename={
          type === 'dir' ? '__dir__'
            : type === 'excalidraw' ? 'untitled.excalidraw'
              : type === 'md' ? 'untitled.md'
                : 'untitled'
        }
        isDirectory={type === 'dir'}
      />
      <InlineInput
        initialValue={
          type === 'dir' ? 'new-folder'
            : type === 'excalidraw' ? 'untitled.excalidraw'
              : type === 'md' ? 'untitled.md'
                : 'untitled.txt'
        }
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    </div>
  );
}

type CreatingState = { type: 'file' | 'dir' | 'excalidraw' | 'md'; dir: string } | null;

// ── File Tree Node ───────────────────────────────────────────────

// memo() so re-renders of FileExplorer (agent status updates, dirty-flag
// changes, polls) don't reconcile every row of a large expanded tree —
// with thousands of files (e.g. an image-heavy folder) that reconciliation
// alone caused visible periodic UI freezes. All props are primitives or
// useCallback/useMemo-stabilized in the parent, so the shallow compare
// only fails for rows whose inputs actually changed.
const FileTreeNode = memo(function FileTreeNode({
  entry,
  depth,
  selectedPath,
  onSelect,
  onContextMenu,
  renamingPath,
  onRenameSubmit,
  onRenameCancel,
  refreshKey,
  revealRequest,
  dragHover,
  onDragStartItem,
  onDragOverItem,
  onDropItem,
  onDragEndItem,
  gitDecorations,
  showHiddenFiles,
  changedPathsFilter,
  creating,
  onCreateSubmit,
  onCreateCancel,
}: {
  entry: FileEntry;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  renamingPath: string | null;
  onRenameSubmit: (oldPath: string, newName: string) => void;
  onRenameCancel: () => void;
  refreshKey: number;
  revealRequest: { path: string; nonce: number } | null;
  dragHover: string | null;
  onDragStartItem: (e: React.DragEvent, entry: FileEntry) => void;
  onDragOverItem: (e: React.DragEvent, entry: FileEntry) => void;
  onDropItem: (e: React.DragEvent, entry: FileEntry) => void;
  onDragEndItem: () => void;
  gitDecorations: Map<string, string>;
  showHiddenFiles: boolean;
  /** When non-null, only paths in this Set are rendered. Drives the
   * "show only git-changed files" filter in the toolbar. */
  changedPathsFilter: Set<string> | null;
  /** In-flight "New File / New Folder" request. When its dir is THIS
   * directory, the inline name input renders under this row. */
  creating: CreatingState;
  onCreateSubmit: (name: string) => void;
  onCreateCancel: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [children, setChildren] = useState<FileEntry[]>([]);
  const rowRef = useRef<HTMLDivElement>(null);
  const appliedRevealRef = useRef<number>(-1);

  const loadChildren = useCallback(async () => {
    const entries = await window.api.listDir(entry.path);
    setChildren(entries);
  }, [entry.path]);

  useEffect(() => {
    if (expanded && entry.isDirectory) {
      loadChildren();
    }
  }, [refreshKey, expanded, entry.isDirectory, loadChildren]);

  // Creating a file/folder INSIDE this directory (context menu → New
  // File / New Folder) — expand so the inline name input is visible.
  useEffect(() => {
    if (creating && entry.isDirectory && creating.dir === entry.path) {
      setExpanded(true);
    }
  }, [creating, entry.isDirectory, entry.path]);

  // Auto-expand directories when the "show changed only" filter is
  // active so every visible folder is fanned out — otherwise the
  // user would still have to click each one to see its content,
  // which defeats the point of the view.
  useEffect(() => {
    if (changedPathsFilter && entry.isDirectory && changedPathsFilter.has(toPosix(entry.path))) {
      setExpanded(true);
    }
  }, [changedPathsFilter, entry.isDirectory, entry.path]);

  // External reveal request — expand ancestor directories on the path to
  // the target, and scroll the matching leaf row into view. Nonce-gated so
  // re-clicking the same file from the terminal still triggers expansion
  // even if the user has since collapsed the tree manually.
  useEffect(() => {
    if (!revealRequest) return;
    if (appliedRevealRef.current === revealRequest.nonce) return;
    const target = revealRequest.path;
    const isAncestor =
      entry.isDirectory &&
      (target.startsWith(entry.path + '/') || target.startsWith(entry.path + '\\'));
    if (isAncestor) {
      appliedRevealRef.current = revealRequest.nonce;
      if (!expanded) setExpanded(true);
      return;
    }
    if (!entry.isDirectory && entry.path === target) {
      appliedRevealRef.current = revealRequest.nonce;
      // Wait one frame so the row's final layout (after sibling expansions)
      // is settled before scrolling.
      requestAnimationFrame(() => {
        rowRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }
  }, [revealRequest, entry.isDirectory, entry.path, expanded]);

  const handleToggle = async () => {
    if (entry.isDirectory) {
      if (!expanded) {
        await loadChildren();
      }
      setExpanded(!expanded);
    } else {
      onSelect(entry.path);
    }
  };

  const handleCtxMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    onContextMenu(e, entry);
  };

  // Skip this row entirely when the filter is on and we're not on
  // the changed-path set. Kept here (after all hooks) so the hook
  // call order stays stable across renders — moving this earlier
  // crashes React with a rules-of-hooks violation.
  if (changedPathsFilter && !changedPathsFilter.has(toPosix(entry.path))) {
    return null;
  }

  const isSelected = entry.path === selectedPath;
  const isRenaming = entry.path === renamingPath;
  const dropTargetDir = entry.isDirectory ? entry.path : parentDir(entry.path);
  const isDropTarget = dragHover === dropTargetDir;

  // T-043: git decoration for this row. Map keys are forward-slash absolute
  // paths; normalize entry.path so the lookup matches on Windows too.
  const gitStatus = !entry.isDirectory ? gitDecorations.get(toPosix(entry.path)) : undefined;
  const gitClass = gitStatus ? ` git-${gitStatus}` : '';
  const gitBadge = gitStatus
    ? (gitStatus === 'modified' ? 'M'
      : gitStatus === 'added' ? 'A'
      : gitStatus === 'deleted' ? 'D'
      : gitStatus === 'untracked' ? '?'
      : gitStatus === 'renamed' ? 'R'
      : gitStatus === 'conflicted' ? 'C'
      : '')
    : '';

  return (
    <>
      <div
        ref={rowRef}
        className={`file-tree-item${isSelected ? ' file-tree-selected' : ''}${isDropTarget ? ' file-tree-drop-target' : ''}${gitClass}`}
        style={{ paddingLeft: 12 + depth * 16 }}
        onClick={handleToggle}
        onContextMenu={handleCtxMenu}
        draggable={!isRenaming}
        onDragStart={(e) => onDragStartItem(e, entry)}
        onDragOver={(e) => onDragOverItem(e, entry)}
        onDrop={(e) => onDropItem(e, entry)}
        onDragEnd={onDragEndItem}
      >
        {entry.isDirectory && (
          <span className="file-tree-arrow" style={{ transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.15s' }}>
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 3 11 8 6 13" />
            </svg>
          </span>
        )}
        <FileIcon filename={entry.name} isDirectory={entry.isDirectory} isExpanded={expanded} />
        {isRenaming ? (
          <InlineInput
            initialValue={entry.name}
            onSubmit={(newName) => onRenameSubmit(entry.path, newName)}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="file-tree-name">{entry.name}</span>
        )}
        {gitBadge && <span className="file-tree-git-badge" title={`git: ${gitStatus}`}>{gitBadge}</span>}
      </div>
      {expanded && creating && entry.isDirectory && creating.dir === entry.path && (
        <CreateInputRow
          type={creating.type}
          paddingLeft={12 + (depth + 1) * 16}
          onSubmit={onCreateSubmit}
          onCancel={onCreateCancel}
        />
      )}
      {expanded &&
        children
          .filter((child) => showHiddenFiles || !child.name.startsWith('.'))
          .map((child) => (
          <FileTreeNode
            key={child.path}
            entry={child}
            depth={depth + 1}
            selectedPath={selectedPath}
            onSelect={onSelect}
            onContextMenu={onContextMenu}
            renamingPath={renamingPath}
            onRenameSubmit={onRenameSubmit}
            onRenameCancel={onRenameCancel}
            refreshKey={refreshKey}
            revealRequest={revealRequest}
            dragHover={dragHover}
            onDragStartItem={onDragStartItem}
            onDragOverItem={onDragOverItem}
            onDropItem={onDropItem}
            onDragEndItem={onDragEndItem}
            gitDecorations={gitDecorations}
            showHiddenFiles={showHiddenFiles}
            changedPathsFilter={changedPathsFilter}
            creating={creating}
            onCreateSubmit={onCreateSubmit}
            onCreateCancel={onCreateCancel}
          />
        ))}
    </>
  );
});

// ── Main FileExplorer ────────────────────────────────────────────

export const FileExplorer = forwardRef<FileExplorerHandle, FileExplorerProps>(function FileExplorer({
  workingDirectory,
  hidden = false,
  pendingOpenPath,
  onPendingOpenHandled,
  formatOnSave = false,
  trimWhitespaceOnSave = false,
  finalNewlineOnSave = false,
  stickyScroll: stickyScrollEnabled = true,
  showHiddenFiles = true,
  showChangedOnly: showChangedOnlyProp,
  onShowChangedOnlyChange,
  initialTabs,
  onTabsChange,
  onAdjustEditorFontSize,
  onDirtyChange,
  editorEngine = 'monaco',
  editorFontSize = 13,
  diffContextLines = 6,
  fileTreeWidth = 240,
  fileTreeAutoHide = false,
  onFileTreeLayoutChange,
}: FileExplorerProps, ref) {
  const [rootEntries, setRootEntries] = useState<FileEntry[]>([]);
  const [tabs, setTabs] = useState<FileTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [modifiedSet, setModifiedSet] = useState<Set<string>>(new Set());
  // Spike: when the Monaco engine is active and the open file is a
  // plain code/text file (not diff/markdown/image/excalidraw), this
  // holds its path and the render swaps in <MonacoFileEditor> instead
  // of mounting CodeMirror. null = use the CodeMirror host.
  const [monacoPath, setMonacoPath] = useState<string | null>(null);
  // Spike: when Monaco is the engine AND the show-changed filter is on
  // AND a git baseline exists, this holds the path and the render swaps
  // in <MonacoDiffEditor> (inline diff vs HEAD). Mutually exclusive with
  // monacoPath — a file is either plain-Monaco or diff-Monaco, not both.
  const [monacoDiffPath, setMonacoDiffPath] = useState<string | null>(null);
  // Jump-to-line request for the Monaco editors (Find-in-Files result
  // click, file:line links). Set/cleared by mountEditor; consumed by
  // whichever Monaco editor is mounted for the matching path. The
  // CodeMirror path handles gotoLine inline and ignores this.
  const [editorGoto, setEditorGoto] = useState<{ path: string; line: number; nonce: number } | null>(null);
  // Monaco diff layout: false = inline (single column), true = side-by-side
  // (two files). Toggled from the toolbar; applied live without remount.
  const [diffSideBySide, setDiffSideBySide] = useState(false);
  // Monaco diff: collapse unchanged regions to ~6 context lines around
  // each change, so a reviewer sees only what the agent touched.
  // Toggled from the toolbar; applied live.
  const [diffHideUnchanged, setDiffHideUnchanged] = useState(false);
  const editorEngineRef = useRef(editorEngine);
  editorEngineRef.current = editorEngine;
  const monacoPathRef = useRef<string | null>(null);
  monacoPathRef.current = monacoPath;
  const monacoDiffPathRef = useRef<string | null>(null);
  monacoDiffPathRef.current = monacoDiffPath;
  // Mirror tabs + modifiedSet into refs so the once-attached fs.watch
  // listener (registered in a useEffect with stable deps) can read the
  // latest tab list / dirty flags without re-subscribing on every render.
  const tabsRef = useRef<FileTab[]>([]);
  tabsRef.current = tabs;
  const modifiedSetRef = useRef<Set<string>>(new Set());
  modifiedSetRef.current = modifiedSet;
  const [saving, setSaving] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  // Per-tab view/edit mode for .md files. Default is 'view' on first open
  // — Fork-style. Tabs of non-md files just don't appear here. We mirror
  // the state into a ref so `mountEditor` and other useCallback closures
  // can read the current value without forming a stale-state bug.
  const [mdViewMode, setMdViewMode] = useState<Map<string, 'view' | 'edit'>>(new Map());
  const mdViewModeRef = useRef<Map<string, 'view' | 'edit'>>(new Map());
  // Snapshot of the rendered-markdown content per md tab. Updated on
  // (re)mount + on save so the view-mode preview stays fresh without
  // re-reading from disk on every render.
  const [mdContent, setMdContent] = useState<Map<string, string>>(new Map());
  // Per-tab loaded content for `.excalidraw` files. Drives the
  // ExcalidrawEditor's initialContent — gating the editor's mount on this
  // map being populated avoids a race where the editor mounts with `''`
  // before the disk read completes (which would later overwrite the file
  // on save with an empty scene).
  const [excalidrawContent, setExcalidrawContent] = useState<Map<string, string>>(new Map());
  // Drives the tree's auto-expand + scroll-into-view when a file is opened
  // externally (e.g. by clicking a file link in the agent terminal).
  const [revealRequest, setRevealRequest] = useState<{ path: string; nonce: number } | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const monacoRef = useRef<MonacoFileEditorHandle | null>(null);
  const excalidrawRef = useRef<ExcalidrawEditorHandle | null>(null);
  const activePathRef = useRef<string | null>(null);
  // Store editor doc content per tab so we can restore on switch
  const docCacheRef = useRef<Map<string, string>>(new Map());
  // Last-saved (baseline) content per file — used to clear the dirty flag
  // when the user undoes back to the saved state.
  const savedContentRef = useRef<Map<string, string>>(new Map());

  // Context menu state
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: FileEntry | null } | null>(null);
  const [clipboard, setClipboard] = useState<string | null>(null);
  // T-043 tab right-click menu state.
  const [tabCtxMenu, setTabCtxMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  // T-043 git decorations for the file tree — map of absolute path
  // to short status code (M/A/D/?/R). Refreshed periodically and
  // whenever the user invokes a tree refresh.
  const [gitDecorations, setGitDecorations] = useState<Map<string, string>>(new Map());
  // Conflicted files open in the 3-way merge editor by default; this set
  // tracks the ones the user has toggled back to the normal editor.
  const [threeWayOff, setThreeWayOff] = useState<Set<string>>(new Set());
  // Mirror of gitDecorations for the async open handler (reads latest).
  const gitDecorationsRef = useRef(gitDecorations);
  gitDecorationsRef.current = gitDecorations;
  // When true, the file tree filters to only files that appear in
  // gitDecorations (modified / added / deleted / untracked /
  // renamed) plus the folder chain needed to reach them. Useful
  // for "show me what changed" reviews without leaving the editor.
  // Off by default; not persisted across restarts — it's a
  // session-local view.
  // Controlled/uncontrolled hybrid: if the parent passes
  // `showChangedOnly` we treat it as the source of truth (App.tsx
  // persists per-profile to settings.openFunctionTabs[key].showChanged);
  // otherwise we fall back to local state so the explorer still
  // works standalone.
  const [showChangedOnlyInternal, setShowChangedOnlyInternal] = useState(false);
  const showChangedOnly = showChangedOnlyProp ?? showChangedOnlyInternal;
  const setShowChangedOnly = useCallback((updater: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof updater === 'function' ? updater(showChangedOnly) : updater;
    if (onShowChangedOnlyChange) onShowChangedOnlyChange(next);
    if (showChangedOnlyProp === undefined) setShowChangedOnlyInternal(next);
  }, [showChangedOnly, showChangedOnlyProp, onShowChangedOnlyChange]);
  // Mirrored so `mountEditor` (which closes over a stable deps array)
  // sees the current toggle without needing to be rebuilt.
  const showChangedOnlyRef = useRef(false);
  showChangedOnlyRef.current = showChangedOnly;
  // Cached `git show HEAD:<path>` snapshots, keyed by absolute path.
  // Populated lazily before mounting the editor when the toggle is on
  // so the unified diff view has its baseline available synchronously
  // on remount. `null` means "tracked but lookup failed / new file" —
  // we still flag the entry to avoid refetching on every remount.
  const gitBaselinesRef = useRef<Map<string, string | null>>(new Map());
  // Bumped to force a re-render when the open diff's HEAD baseline is
  // re-fetched after a refresh (e.g. a commit changed HEAD).
  const [, setDiffBaselineTick] = useState(0);
  // Ln/Col + EOL for the editor status bar — fed by whichever Monaco
  // editor (plain / diff / 3-way result) is currently mounted.
  const [editorStatus, setEditorStatus] = useState<EditorStatusInfo | null>(null);
  // T-026: when set, render the FileHistoryView overlay for this path.
  // Cleared by the overlay's close button or Esc keypress.
  const [historyFile, setHistoryFile] = useState<{ path: string; name: string; initialSha?: string }| null>(null);
  // T-027: per-path toggle for the blame gutter, plus cached blame data
  // so reopening a file doesn't refetch unnecessarily. Toggling flips
  // the set and remounts the editor with the gutter included.
  const [blameEnabled, setBlameEnabled] = useState<Set<string>>(new Set());
  const [blameDataByPath, setBlameDataByPath] = useState<Map<string, GitBlameLine[]>>(new Map());
  // Mirrored into refs so `mountEditor` (a useCallback that depends on
  // many stable values) can read the current state without forming a
  // dependency cycle that re-creates the editor on every keystroke.
  const blameEnabledRef = useRef<Set<string>>(new Set());
  blameEnabledRef.current = blameEnabled;
  const blameDataByPathRef = useRef<Map<string, GitBlameLine[]>>(new Map());
  blameDataByPathRef.current = blameDataByPath;
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [creating, setCreating] = useState<{ type: 'file' | 'dir' | 'excalidraw' | 'md'; dir: string } | null>(null);
  // "New…" dropdown in the tree header (file / folder / excalidraw / md).
  // The menu is position:fixed (anchored to the button's screen rect) so
  // it escapes the tree pane's `overflow: hidden` clip.
  const [createMenuPos, setCreateMenuPos] = useState<{ top: number; right: number } | null>(null);
  const createMenuOpen = createMenuPos !== null;
  const [treeWidth, setTreeWidth] = useState(fileTreeWidth);
  useEffect(() => { setTreeWidth(fileTreeWidth); }, [fileTreeWidth]);
  const treeWidthRef = useRef(treeWidth);
  treeWidthRef.current = treeWidth;
  // Auto-hide: the tree tucks behind the rail and `treePeek` slides it out
  // while hovered. It stays mounted either way, so expanded folders and
  // scroll position survive.
  const [treeAutoHide, setTreeAutoHide] = useState(fileTreeAutoHide);
  useEffect(() => { setTreeAutoHide(fileTreeAutoHide); }, [fileTreeAutoHide]);
  const [treePeek, setTreePeek] = useState(false);
  const peekTimerRef = useRef<number | null>(null);
  const pointerInTreeRef = useRef(false);
  const schedulePeek = useCallback((open: boolean, delay: number) => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
    peekTimerRef.current = window.setTimeout(() => {
      peekTimerRef.current = null;
      setTreePeek(open);
    }, delay);
  }, []);
  useEffect(() => () => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
  }, []);
  // Unclamped width during a drag, so releasing below TREE_COLLAPSE_AT
  // collapses the tree rather than stopping at TREE_MIN_WIDTH.
  const rawTreeWidthRef = useRef<number | null>(null);
  // Width when the drag began, restored if the drag ends in a collapse so
  // the tree comes back at the width the user chose.
  const dragStartTreeWidthRef = useRef<number | null>(null);
  // DnD: source path tracked in a ref (no re-render needed during drag);
  // current target dir in state (drives the drop highlight).
  const dragSourceRef = useRef<string | null>(null);
  const [dragHover, setDragHover] = useState<string | null>(null);

  // Keep the peeking tree open while the user is mid-interaction with
  // something it spawned: the context menu and "New…" menu are
  // position:fixed outside the tree, so reaching them must not dismiss it.
  // When the interaction ends, close unless the pointer is back over it.
  const treeHoldOpen = ctxMenu !== null || createMenuOpen || deleteTarget !== null
    || renamingPath !== null || creating !== null || dragHover !== null;
  const prevTreeHoldRef = useRef(treeHoldOpen);
  useEffect(() => {
    const wasHeld = prevTreeHoldRef.current;
    prevTreeHoldRef.current = treeHoldOpen;
    if (wasHeld && !treeHoldOpen && treeAutoHide && !pointerInTreeRef.current) {
      schedulePeek(false, TREE_PEEK_CLOSE_MS);
    }
  }, [treeAutoHide, treeHoldOpen, schedulePeek]);
  const onTreePointerEnter = useCallback(() => {
    pointerInTreeRef.current = true;
    schedulePeek(true, 0);
  }, [schedulePeek]);
  const onTreePointerLeave = useCallback(() => {
    pointerInTreeRef.current = false;
    if (!treeHoldOpen) schedulePeek(false, TREE_PEEK_CLOSE_MS);
  }, [treeHoldOpen, schedulePeek]);
  // Escape tucks a peeking tree away wherever focus is. Listening (not
  // capturing) so editors and the terminal still get the key.
  useEffect(() => {
    if (!treeAutoHide || !treePeek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !treeHoldOpen) schedulePeek(false, 0);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [treeAutoHide, treePeek, treeHoldOpen, schedulePeek]);

  // Close-tab dialog
  const [closingTabPath, setClosingTabPath] = useState<string | null>(null);

  // Files whose on-disk content differs from what's in the editor AND
  // the editor has unsaved local edits — surfaces a "this file changed
  // outside Vyb" banner so the user can pick: reload (lose local edits)
  // or keep editing (will overwrite the disk version on save).
  const [conflictPaths, setConflictPaths] = useState<Set<string>>(new Set());

  const handleTreeResize = useCallback((delta: number) => {
    if (dragStartTreeWidthRef.current === null) dragStartTreeWidthRef.current = treeWidthRef.current;
    const raw = (rawTreeWidthRef.current ?? treeWidthRef.current) - delta;
    rawTreeWidthRef.current = raw;
    setTreeWidth(Math.max(TREE_MIN_WIDTH, Math.min(TREE_MAX_WIDTH, raw)));
  }, []);

  const setTreeAutoHideMode = useCallback((next: boolean) => {
    if (peekTimerRef.current !== null) window.clearTimeout(peekTimerRef.current);
    peekTimerRef.current = null;
    setTreeAutoHide(next);
    setTreePeek(false);
    onFileTreeLayoutChange?.({ fileTreeAutoHide: next });
  }, [onFileTreeLayoutChange]);

  const handleTreeResizeEnd = useCallback(() => {
    const raw = rawTreeWidthRef.current;
    const startWidth = dragStartTreeWidthRef.current;
    rawTreeWidthRef.current = null;
    dragStartTreeWidthRef.current = null;
    if (raw === null) return;
    // Dragging a docked tree well past the minimum switches to auto-hide.
    // A peeking tree is already tucked away, so there it just clamps.
    if (raw < TREE_COLLAPSE_AT && !treeAutoHide) {
      if (startWidth !== null) setTreeWidth(startWidth);
      setTreeAutoHideMode(true);
    } else {
      onFileTreeLayoutChange?.({ fileTreeWidth: treeWidthRef.current });
    }
  }, [onFileTreeLayoutChange, setTreeAutoHideMode, treeAutoHide]);


  const refresh = useCallback(() => {
    window.api.listDir(workingDirectory).then(setRootEntries);
    setRefreshKey((k) => k + 1);
  }, [workingDirectory]);

  /** A file the user has open changed underneath us. If their working
   * copy is clean, reload the buffer silently so they always see the
   * latest disk contents. If they have unsaved edits, flag the tab as
   * conflicted — a banner appears in the editor area letting them
   * choose between "Reload from disk" (drops local edits) and "Keep
   * mine" (ignores the change; the next Save overwrites). */
  const handleExternalFileChange = useCallback(async (absPath: string) => {
    const tab = tabsRef.current.find((t) => t.path === absPath);
    if (!tab) return;
    // Binary viewers (image / PDF / Word) re-read from disk via
    // local-file:// — never pull their bytes into the text doc cache.
    if (isImageFile(fileName(absPath)) || isPdfFile(fileName(absPath)) || isDocxFile(fileName(absPath))) return;
    let diskContent: string | null = null;
    try {
      diskContent = await window.api.readFile(absPath);
    } catch {
      diskContent = null;
    }
    if (diskContent === null) {
      // File was deleted underneath the editor. Best-effort: leave the
      // buffer alone but mark conflict so the user knows the next save
      // will recreate it.
      setConflictPaths((prev) => {
        if (prev.has(absPath)) return prev;
        const next = new Set(prev);
        next.add(absPath);
        return next;
      });
      return;
    }
    const isDirty = modifiedSetRef.current.has(absPath);
    const baseline = savedContentRef.current.get(absPath);
    if (diskContent === baseline) {
      // Spurious watch event (e.g. atime touch on the same content) —
      // nothing to do.
      return;
    }
    if (isDirty) {
      setConflictPaths((prev) => {
        if (prev.has(absPath)) return prev;
        const next = new Set(prev);
        next.add(absPath);
        return next;
      });
      return;
    }
    // Clean — apply the new content silently. Update both the saved
    // baseline (so the dirty detector keeps tracking against the new
    // disk content) and the in-editor doc if this is the active tab.
    docCacheRef.current.set(absPath, diskContent);
    savedContentRef.current.set(absPath, diskContent);
    if (isMdFile(fileName(absPath))) {
      setMdContent((m) => { const n = new Map(m); n.set(absPath, diskContent); return n; });
    }
    if (isExcalidrawFile(fileName(absPath))) {
      setExcalidrawContent((m) => { const n = new Map(m); n.set(absPath, diskContent); return n; });
    }
    if (activePathRef.current === absPath && viewRef.current) {
      const view = viewRef.current;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: diskContent },
      });
    }
    // Monaco path: the mounted editor's model is written once at mount, so
    // an external change must be pushed in explicitly (the CodeMirror
    // dispatch above doesn't reach it). Preserves cursor/scroll/undo and
    // re-baselines internally. No-op when the plain Monaco editor isn't
    // the active view (ref is null) or content already matches.
    if (activePathRef.current === absPath) {
      monacoRef.current?.applyExternalReload(diskContent);
    }
  }, []);

  // Subscribe to filesystem changes under workingDirectory. Tree refresh
  // T-043: poll git status periodically to drive tree decorations.
  // Cheap — `getGitChangedFiles` is the same call the Git panel
  // makes. Skipped when the FileExplorer is hidden so we don't spin
  // on background profiles. 10s cadence matches the StatusBar's
  // own poll.
  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const changed = await window.api.getGitChangedFiles(workingDirectory);
        if (cancelled) return;
        const map = new Map<string, string>();
        // Key by forward-slash absolute paths. git's f.path is already
        // forward-slash; the working dir may have backslashes on Windows,
        // so normalize it too. Lookups (entry.path) are normalized to match.
        const base = toPosix(workingDirectory).replace(/\/+$/, '');
        for (const f of changed) {
          const abs = `${base}/${f.path}`;
          map.set(abs, f.status);
        }
        // Keep the previous Map when the poll found nothing new — a fresh
        // identity every 10 s would re-render the whole tree (thousands of
        // rows in big projects) even though not a single row changed.
        setGitDecorations((prev) => {
          if (prev.size === map.size) {
            let same = true;
            for (const [k, v] of map) {
              if (prev.get(k) !== v) { same = false; break; }
            }
            if (same) return prev;
          }
          return map;
        });
      } catch { /* not a repo, etc. */ }
    };
    // Initial refresh runs right away; the recurring poll starts on
    // a 5 s offset so it doesn't fire in the same tick as the
    // StatusBar's git status poll (both used to align on mount,
    // doubling main-process load every 10 s). With the offset they
    // alternate every 5 s instead of pile-up every 10 s.
    refresh();
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = setTimeout(() => {
      if (cancelled) return;
      interval = setInterval(refresh, 10_000);
    }, 5_000);
    return () => {
      cancelled = true;
      clearTimeout(start);
      if (interval) clearInterval(interval);
    };
  }, [hidden, workingDirectory, refreshKey]);

  // T-043 reveal-in-tree handler. Bumps the existing revealRequest
  // ref with the current active tab's path so the tree expands its
  // ancestors and scrolls the leaf into view. Wired to a toolbar
  // button and to Cmd+Shift+E.
  const revealActiveInTree = useCallback(() => {
    if (!activeTabPath) return;
    setRevealRequest({ path: activeTabPath, nonce: Date.now() });
  }, [activeTabPath]);

  // Close the tab context menu on outside click.
  useEffect(() => {
    if (!tabCtxMenu) return;
    const handler = () => setTabCtxMenu(null);
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, [tabCtxMenu]);

  // T-043: Find & Replace button. Opens CodeMirror's standard
  // search panel, then dispatches the panel's own Mod-Alt-f keymap
  // entry to flip on replace mode. `@codemirror/search` exports
  // `openSearchPanel` but not the "show replace" command, so we
  // synthesise the keystroke against the editor DOM — basicSetup's
  // searchKeymap is what binds Mod-Alt-f to that internal toggle.
  const openFindReplace = useCallback(() => {
    // Monaco (default engine): open its built-in Find & Replace widget.
    if (monacoRef.current) {
      monacoRef.current.openFind();
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    openSearchPanel(view);
    view.dom.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      altKey: true,
      metaKey: true,
      ctrlKey: false,
      bubbles: true,
      cancelable: true,
    }));
  }, []);

  useEffect(() => {
    if (hidden) return;
    const handler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || !e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        revealActiveInTree();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hidden, revealActiveInTree]);

  // Live "as-you-type" search in the CodeMirror Find / Find&Replace
  // panel. CodeMirror's default behavior only highlights matches —
  // you still have to press Enter to jump the selection to one.
  // Listen for input events on the search panel's input and call
  // `findNext` so the editor cursor lands on the first match
  // immediately. Skip when the query is empty (don't snap selection
  // away from where the user was). Debounced so a fast typer
  // doesn't trigger findNext on every keystroke; the highlight
  // update from CodeMirror's own listener still happens live.
  useEffect(() => {
    if (hidden) return;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handler = (e: Event) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.name !== 'search') return; // CodeMirror's search field
      if (!target.closest('.cm-search')) return;
      // Only act for THIS FileExplorer's editor — other CodeMirror
      // instances on the page (ReadmeViewer's edit mode, the
      // FileHistoryView's diff renderer, etc.) have their own state.
      const editorDom = target.closest('.cm-editor');
      const view = viewRef.current;
      if (!view || !editorDom || view.dom !== editorDom) return;
      const input = target;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!input.isConnected) return;
        const value = input.value;
        if (!value) return; // empty query = no-op
        findNext(view);
        // findNext steals focus and triggers the search panel's
        // own selection-change handler, which calls .select() on
        // the input — selecting the full query text. Without
        // restoring focus + cursor, the user's next keystroke
        // overwrites everything they've typed so far. Put focus
        // back on the input with the cursor at the end so typing
        // appends.
        input.focus();
        const end = value.length;
        try { input.setSelectionRange(end, end); } catch { /* ignore */ }
      }, 80);
    };
    document.addEventListener('input', handler, true);
    return () => {
      document.removeEventListener('input', handler, true);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [hidden]);

  // happens on every event; open-tab content gets the silent-reload /
  // conflict-banner treatment via handleExternalFileChange.
  useEffect(() => {
    // No watcher while this explorer is hidden (background profile or
    // non-Files tab). A working directory with a continuously-writing
    // process (screen grabber, build watcher) otherwise keeps EVERY
    // mounted explorer's refresh pipeline churning in the background.
    // On unhide the effect re-runs: one refresh + a reconcile of open
    // tabs covers everything missed while unwatched.
    if (hidden) return;
    let cancelled = false;
    let watchId: string | null = null;
    let unsub: (() => void) | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    refresh();
    for (const t of tabsRef.current) handleExternalFileChange(t.path);

    window.api.watchDir(workingDirectory).then((id) => {
      if (cancelled || !id) return;
      watchId = id;
      unsub = window.api.onFileWatchChange((p) => {
        if (p.watchId !== watchId) return;
        // Debounce tree refresh — main already coalesces bursts (200 ms
        // window), so this mostly guards against several distinct paths
        // arriving from one logical change.
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { refresh(); }, 250);
        // For an open tab whose path matches, reconcile content.
        if (p.absPath) handleExternalFileChange(p.absPath);
      });
    });

    // One-time warning if this working directory is a home/cloud root or
    // otherwise huge. The tree still works (lazy per level) but deep
    // auto-refresh is disabled and scanning is slow — point the profile
    // at a specific project folder for the best experience.
    if (!warnedLargeDirs.has(workingDirectory)) {
      window.api.isLargeDir(workingDirectory).then((large) => {
        if (cancelled || !large) return;
        if (warnedLargeDirs.has(workingDirectory)) return;
        warnedLargeDirs.add(workingDirectory);
        toastInfo(
          'This working directory is very large (home or cloud-sync folder). The file tree may be slow and live auto-refresh is limited — point the profile at a specific project folder for best results.',
        );
      }).catch((): void => undefined);
    }

    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      if (unsub) unsub();
      if (watchId) window.api.unwatchDir(watchId).catch((): void => undefined);
    };
  }, [hidden, workingDirectory, refresh, handleExternalFileChange]);

  // ── DnD move (drag a tree item into another folder) ─────────────
  // We use the same conventions as ReadmeViewer's tree: posix-style `/`
  // separator, custom MIME so we don't react to OS file drops here, and
  // a refusal to move a folder into itself or into a descendant.
  const isValidDndMove = (src: string, targetDir: string): boolean => {
    if (!src || !targetDir) return false;
    if (parentDir(src) === targetDir) return false;
    if (targetDir === src) return false;
    if (targetDir.startsWith(src + '/')) return false;
    return true;
  };

  // Copy OS files (dragged from Finder/desktop) into `targetDir`. Returns
  // true if it handled a file payload. Paths are resolved synchronously via
  // webUtils before any await, since the DataTransfer is neutered once the
  // drop handler yields.
  const importDroppedFiles = useCallback(async (e: React.DragEvent, targetDir: string): Promise<boolean> => {
    const items = [...e.dataTransfer.files]
      .map((f) => ({ src: window.api.getPathForFile(f), name: f.name }))
      .filter((it) => it.src);
    if (items.length === 0) return false;
    for (const it of items) {
      const dest = `${targetDir.replace(/\/$/, '')}/${it.name}`;
      if (dest === it.src) continue; // dropped onto its own location
      try {
        await window.api.copyFile(it.src, dest);
      } catch {
        toastError(`Couldn't copy ${it.name}`);
      }
    }
    refresh();
    return true;
  }, [refresh]);

  const handleDragStartItem = useCallback((e: React.DragEvent, entry: FileEntry) => {
    dragSourceRef.current = entry.path;
    e.dataTransfer.setData('application/x-vyb-path', entry.path);
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDragOverItem = useCallback((e: React.DragEvent, entry: FileEntry) => {
    const targetDir = entry.isDirectory ? entry.path : parentDir(entry.path);
    const internal = e.dataTransfer.types.includes('application/x-vyb-path');
    const external = e.dataTransfer.types.includes('Files');
    if (internal) {
      const src = dragSourceRef.current;
      if (!src || !isValidDndMove(src, targetDir)) return;
      e.dataTransfer.dropEffect = 'move';
    } else if (external) {
      e.dataTransfer.dropEffect = 'copy';
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setDragHover(targetDir);
  }, []);

  const handleDropItem = useCallback(async (e: React.DragEvent, entry: FileEntry) => {
    const src = e.dataTransfer.getData('application/x-vyb-path') || dragSourceRef.current;
    dragSourceRef.current = null;
    setDragHover(null);
    const targetDir = entry.isDirectory ? entry.path : parentDir(entry.path);
    if (!src) {
      // No internal payload → OS files dragged in from Finder → copy them.
      if (e.dataTransfer.files.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        await importDroppedFiles(e, targetDir);
      }
      return;
    }
    if (!isValidDndMove(src, targetDir)) return;
    e.preventDefault();
    e.stopPropagation();
    const newPath = `${targetDir.replace(/\/$/, '')}/${fileName(src)}`;
    if (newPath === src) return;
    const ok = await window.api.renameFile(src, newPath);
    if (ok) {
      // Follow the file in any open tab so the user doesn't get a
      // mysterious "missing file" after the move.
      setTabs((prev) => prev.map((t) => (t.path === src ? { ...t, path: newPath, name: fileName(newPath) } : t)));
      if (activePathRef.current === src) {
        activePathRef.current = newPath;
        setActiveTabPath(newPath);
      }
      // Move per-tab caches under the new key.
      const cached = docCacheRef.current.get(src);
      if (cached !== undefined) { docCacheRef.current.set(newPath, cached); docCacheRef.current.delete(src); }
      const saved = savedContentRef.current.get(src);
      if (saved !== undefined) { savedContentRef.current.set(newPath, saved); savedContentRef.current.delete(src); }
      if (modifiedSet.has(src)) {
        setModifiedSet((s) => { const n = new Set(s); n.delete(src); n.add(newPath); return n; });
      }
      refresh();
    }
  }, [refresh, modifiedSet, importDroppedFiles]);

  const handleDragEndItem = useCallback(() => {
    dragSourceRef.current = null;
    setDragHover(null);
  }, []);

  // Root drop target — drag a file out of a folder back to the working dir,
  // or drop OS files into the project root.
  const handleRootDragOver = useCallback((e: React.DragEvent) => {
    const internal = e.dataTransfer.types.includes('application/x-vyb-path');
    const external = e.dataTransfer.types.includes('Files');
    if (internal) {
      const src = dragSourceRef.current;
      if (!src || !isValidDndMove(src, workingDirectory)) return;
      e.dataTransfer.dropEffect = 'move';
    } else if (external) {
      e.dataTransfer.dropEffect = 'copy';
    } else {
      return;
    }
    e.preventDefault();
    setDragHover(workingDirectory);
  }, [workingDirectory]);

  const handleRootDrop = useCallback(async (e: React.DragEvent) => {
    const src = e.dataTransfer.getData('application/x-vyb-path') || dragSourceRef.current;
    dragSourceRef.current = null;
    setDragHover(null);
    if (!src) {
      // OS files dropped into the project root → copy them in.
      if (e.dataTransfer.files.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        await importDroppedFiles(e, workingDirectory);
      }
      return;
    }
    if (!isValidDndMove(src, workingDirectory)) return;
    e.preventDefault();
    e.stopPropagation();
    const newPath = `${workingDirectory.replace(/\/$/, '')}/${fileName(src)}`;
    if (newPath === src) return;
    const ok = await window.api.renameFile(src, newPath);
    if (ok) {
      setTabs((prev) => prev.map((t) => (t.path === src ? { ...t, path: newPath, name: fileName(newPath) } : t)));
      if (activePathRef.current === src) {
        activePathRef.current = newPath;
        setActiveTabPath(newPath);
      }
      refresh();
    }
  }, [workingDirectory, refresh, importDroppedFiles]);

  // Load root directory
  useEffect(() => {
    window.api.listDir(workingDirectory).then(setRootEntries);
  }, [workingDirectory]);

  // Cleanup editor on unmount
  useEffect(() => {
    return () => {
      viewRef.current?.destroy();
      // Disable the Edit menu when the file explorer goes away. The menu
      // lives in the application menu (main process), so we have to tell
      // main that we're no longer the editor in scope.
      window.api.setEditMenuState({ hasFile: false, canSave: false });
    };
  }, []);

  // ── Editor helpers ───────────────────────────────────────────

  const saveCurrentDoc = useCallback(() => {
    const path = activePathRef.current;
    if (!path) return;
    if (excalidrawRef.current && isExcalidrawFile(fileName(path))) {
      docCacheRef.current.set(path, excalidrawRef.current.serialize());
      return;
    }
    if (viewRef.current) {
      docCacheRef.current.set(path, viewRef.current.state.doc.toString());
    }
  }, []);

  // Flush every dirty buffer to disk. Used by the app-quit "Save all" path.
  // saveCurrentDoc() first syncs the active editor (CodeMirror live view /
  // Excalidraw) into docCacheRef; inactive tabs and Monaco are already kept
  // current there, so docCacheRef is the source of truth for all dirty paths.
  const saveAll = useCallback(async () => {
    saveCurrentDoc();
    for (const path of [...modifiedSetRef.current]) {
      const content = docCacheRef.current.get(path);
      if (content == null) continue;
      try {
        await window.api.saveFile(path, content);
        savedContentRef.current.set(path, content);
        docCacheRef.current.set(path, content);
      } catch (err) {
        toastError(`Couldn't save ${fileName(path)}: ${errMessage(err)}`);
      }
    }
    setModifiedSet(new Set());
  }, [saveCurrentDoc]);

  useImperativeHandle(ref, () => ({ saveAll }), [saveAll]);

  // Push the dirty-file basenames up to the parent whenever they change, so
  // the sidebar asterisk + quit dialog stay in sync. Read the callback from a
  // ref so a new prop identity doesn't re-fire this on every render.
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  useEffect(() => {
    onDirtyChangeRef.current?.([...modifiedSet]);
  }, [modifiedSet]);

  // T-045: format error (transient toast). Cleared after a few
  // seconds so it doesn't linger after the user has retried.
  const [formatError, setFormatError] = useState<string | null>(null);
  // Mirror formatOnSave into a ref so handleSave (with empty deps)
  // reads the latest value without rebinding when the setting changes.
  const formatOnSaveRef = useRef(formatOnSave);
  formatOnSaveRef.current = formatOnSave;
  const trimOnSaveRef = useRef(trimWhitespaceOnSave);
  trimOnSaveRef.current = trimWhitespaceOnSave;
  const finalNewlineOnSaveRef = useRef(finalNewlineOnSave);
  finalNewlineOnSaveRef.current = finalNewlineOnSave;
  // T-046: sticky-scroll toggle. Read by mountEditor at editor
  // construction time — toggling the setting takes effect on the
  // next tab open / remount, not the live editor.
  const stickyScrollEnabledRef = useRef(stickyScrollEnabled);
  stickyScrollEnabledRef.current = stickyScrollEnabled;
  // T-047: mountEditor closes over an empty deps array; ref-shim so
  // the keymap can fire the latest version of the callback even if
  // the prop changes between mounts.
  const onAdjustEditorFontSizeRef = useRef(onAdjustEditorFontSize);
  onAdjustEditorFontSizeRef.current = onAdjustEditorFontSize;

  // T-045: run Prettier against the active editor buffer.
  // Cursor is approximately preserved via line/column snap — Prettier
  // can rewrite arbitrarily, so we don't try for byte-perfect
  // restoration.
  const handleFormat = useCallback(async (): Promise<boolean> => {
    const path = activePathRef.current;
    if (!path) return false;

    // Monaco (default engine): format the buffer and replace it (kept on
    // the undo stack). Cursor jumps to the top — acceptable for a format.
    if (monacoRef.current) {
      const content = monacoRef.current.getValue();
      const result = await window.api.formatDocument(path, content);
      if (result.error) {
        setFormatError(result.error);
        setTimeout(() => setFormatError(null), 5000);
        return false;
      }
      if (!result.content || result.content === content) return true;
      monacoRef.current.setValue(result.content);
      return true;
    }

    const view = viewRef.current;
    if (!view) return false;
    const sel = view.state.selection.main;
    const lineBefore = view.state.doc.lineAt(sel.head);
    const lineNo = lineBefore.number;
    const col = sel.head - lineBefore.from;
    const content = view.state.doc.toString();
    const result = await window.api.formatDocument(path, content);
    if (result.error) {
      setFormatError(result.error);
      setTimeout(() => setFormatError(null), 5000);
      return false;
    }
    if (!result.content || result.content === content) return true;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: result.content },
    });
    try {
      const targetLine = Math.min(lineNo, view.state.doc.lines);
      const lineAfter = view.state.doc.line(targetLine);
      const pos = Math.min(lineAfter.from + col, lineAfter.to);
      view.dispatch({ selection: EditorSelection.cursor(pos) });
    } catch { /* best-effort */ }
    return true;
  }, []);

  const handleSave = useCallback(async () => {
    const path = activePathRef.current;
    if (!path) return;
    // Format-on-save: run Prettier first so what we write to disk
    // and what's in the buffer end up identical. Format failures
    // surface in the toast but don't block the save.
    if (formatOnSaveRef.current && viewRef.current && !isExcalidrawFile(fileName(path))) {
      await handleFormat();
    }
    let content: string | null = null;
    if (excalidrawRef.current && isExcalidrawFile(fileName(path))) {
      content = excalidrawRef.current.serialize();
    } else if (monacoPathRef.current === path || monacoDiffPathRef.current === path) {
      // Monaco path (plain or diff): there's no CodeMirror view. The
      // Monaco editor's onChange keeps docCacheRef current, so it's the
      // source of truth.
      content = docCacheRef.current.get(path) ?? '';
    } else if (viewRef.current) {
      content = viewRef.current.state.doc.toString();
    }
    if (content === null) return;

    // Whitespace hygiene (opt-in, Settings → Functions). Skipped for
    // Excalidraw scenes — those are serialized JSON documents that
    // should round-trip byte-identically.
    if (!isExcalidrawFile(fileName(path))) {
      let next = content;
      if (trimOnSaveRef.current) {
        next = next.replace(/[ \t]+(\r?\n)/g, '$1').replace(/[ \t]+$/, '');
      }
      if (finalNewlineOnSaveRef.current && next.length > 0 && !next.endsWith('\n')) {
        next += next.includes('\r\n') ? '\r\n' : '\n';
      }
      if (next !== content) {
        content = next;
        // Reflect the transformed text in the visible buffer so editor
        // and disk stay identical (cursor/scroll preserved; the reload
        // re-baselines so the tab doesn't flag dirty). The diff editor
        // self-syncs via its live-follow of docCache below.
        monacoRef.current?.applyExternalReload(content);
        if (viewRef.current) {
          const view = viewRef.current;
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } });
        }
      }
    }
    setSaving(true);
    try {
      await window.api.saveFile(path, content);
    } catch (err) {
      // Disk full, permission denied, file removed underneath us, etc.
      // Surface it — a silently-failed save is the worst case (user
      // thinks their work is on disk when it isn't).
      setSaving(false);
      toastError(`Couldn't save ${fileName(path)}: ${errMessage(err)}`);
      return;
    }
    docCacheRef.current.set(path, content);
    savedContentRef.current.set(path, content);
    setModifiedSet((s) => { const n = new Set(s); n.delete(path); return n; });
    // Save overwrites the disk content with the buffer, so any
    // outstanding conflict warning for this path is now resolved.
    setConflictPaths((prev) => {
      if (!prev.has(path)) return prev;
      const n = new Set(prev);
      n.delete(path);
      return n;
    });
    // Keep the markdown preview in sync so switching to view mode after a
    // save shows the just-saved content.
    if (isMdFile(fileName(path))) {
      setMdContent((m) => { const n = new Map(m); n.set(path, content!); return n; });
    }
    setSaving(false);
  }, []);

  const handleSaveAs = useCallback(async () => {
    const path = activePathRef.current;
    if (!path) return;
    let content: string | null = null;
    if (excalidrawRef.current && isExcalidrawFile(fileName(path))) {
      content = excalidrawRef.current.serialize();
    } else if (monacoRef.current) {
      content = monacoRef.current.getValue();
    } else if (viewRef.current) {
      content = viewRef.current.state.doc.toString();
    } else {
      // Fallback to the cached buffer (kept in sync by either editor).
      content = docCacheRef.current.get(path) ?? null;
    }
    if (content === null) return;
    const newPath = await window.api.saveFileAs(content, path);
    if (newPath) {
      // Update the tab to point to the new path
      const oldPath = path;
      docCacheRef.current.delete(oldPath);
      docCacheRef.current.set(newPath, content);
      savedContentRef.current.delete(oldPath);
      savedContentRef.current.set(newPath, content);
      setTabs((t) => t.map((tab) => tab.path === oldPath ? { path: newPath, name: fileName(newPath) } : tab));
      setActiveTabPath(newPath);
      activePathRef.current = newPath;
      setModifiedSet((s) => { const n = new Set(s); n.delete(oldPath); return n; });
      // The old path's buffer is gone (tab re-pointed), so any external-
      // change conflict on it is moot.
      setConflictPaths((prev) => {
        if (!prev.has(oldPath)) return prev;
        const n = new Set(prev);
        n.delete(oldPath);
        return n;
      });
      refresh();
      return newPath;
    }
    return null;
  }, [refresh]);

  // Monotonic token guarding mountEditor's async continuation. Rapid
  // opens (clicking around the tree) interleave: a stale continuation
  // resuming after a newer mount finishes would write monacoPath /
  // monacoDiffPath for the OLD file while activeTabPath points at the
  // new one — neither editor's render condition matches and the pane
  // shows nothing. Each call bumps the token; continuations bail after
  // every await if a newer mount has started.
  const mountGenRef = useRef(0);

  const mountEditor = useCallback(async (filePath: string, gotoLine?: number) => {
    const gen = ++mountGenRef.current;
    if (viewRef.current) {
      viewRef.current.destroy();
      viewRef.current = null;
    }

    activePathRef.current = filePath;
    setActiveTabPath(filePath);
    // Drop the Monaco routing to "loading" IMMEDIATELY. Leaving the old
    // path in monacoPath/monacoDiffPath while this mount awaits its disk
    // read / git baseline lets a stale value coincide with the new
    // activeTabPath (fast A→B→A switching), mounting an editor from a
    // docCache entry that openInTab already deleted — an empty buffer.
    // Worse, the completion write (setMonacoPath(A) when it's already
    // 'A') is a no-op that triggers no re-render, so the editor stays
    // empty until something else remounts it. Nulling first makes the
    // completion write a real null→path transition every time: the
    // editor always mounts once, after content is actually in the cache.
    setMonacoPath(null);
    setMonacoDiffPath(null);

    // Binary viewers (image / PDF / Word) — rendered from their own
    // blocks; no text editor mounts and nothing enters the doc cache.
    if (isImageFile(fileName(filePath)) || isPdfFile(fileName(filePath)) || isDocxFile(fileName(filePath))) return;

    // Use cached content or load from disk. Always populate the cache so
    // both the editor and the markdown-view path read from the same
    // source.
    let content = docCacheRef.current.get(filePath);
    if (content === undefined) {
      // A null read means the file couldn't be read RIGHT NOW — often the
      // brief window of an agent's atomic save (truncate-then-write or
      // temp+rename), where the path is momentarily missing. Retry once
      // after a beat before giving up.
      let disk = await window.api.readFile(filePath);
      if (disk === null) {
        await new Promise((r) => setTimeout(r, 150));
        disk = await window.api.readFile(filePath);
      }
      if (disk === null) {
        // Still unreadable: show an empty buffer but DON'T cache it —
        // caching would poison every future open of this file with ''.
        // The next open (or the fs.watch reload) re-reads from disk.
        content = '';
      } else {
        content = disk;
        docCacheRef.current.set(filePath, content);
      }
      // A newer mountEditor started while we were reading — abandon this
      // one before it writes any editor-routing state.
      if (gen !== mountGenRef.current) return;
    }
    // Capture the disk baseline once per file — used to detect undo-to-clean.
    if (!savedContentRef.current.has(filePath)) {
      savedContentRef.current.set(filePath, content);
    }

    // Excalidraw files render via the ExcalidrawEditor component (sibling of
    // the CodeMirror host). Stash the loaded content in state so the editor
    // only mounts once it's available — otherwise it'd mount with an empty
    // scene before the disk read finishes and the next save would clobber
    // the file.
    if (isExcalidrawFile(fileName(filePath))) {
      setExcalidrawContent((m) => { const n = new Map(m); n.set(filePath, content!); return n; });
      return;
    }

    // Markdown files default to view mode and skip the CodeMirror mount.
    // We still preload the content so the rendered preview is instant.
    // Read from the ref (not state) so a freshly-toggled mode is seen
    // even when this callback was captured under the previous render.
    if (isMdFile(fileName(filePath))) {
      let mode = mdViewModeRef.current.get(filePath);
      if (mode === undefined) {
        mode = 'view';
        const next = new Map(mdViewModeRef.current);
        next.set(filePath, mode);
        mdViewModeRef.current = next;
        setMdViewMode(next);
      }
      setMdContent((m) => { const n = new Map(m); n.set(filePath, content!); return n; });
      if (mode === 'view') return;
      // Otherwise fall through to mount the editor.
    }

    // Spike: route files to Monaco when that engine is selected.
    // Markdown reaches here only in edit mode (view mode returned above),
    // so markdown edit-mode uses Monaco too. Content is already in
    // docCacheRef, which the Monaco editors read as their initial value.
    if (editorEngineRef.current === 'monaco') {
      // Record (or clear) the jump-to-line request for whichever Monaco
      // editor mounts below. Cleared when this open has no target line so
      // a fresh mount can't replay a stale jump from an earlier open.
      setEditorGoto(gotoLine && gotoLine > 0
        ? { path: filePath, line: gotoLine, nonce: Date.now() }
        : null);
      // In show-changed mode, fetch the HEAD baseline (same cache the
      // CodeMirror merge view uses). With a baseline → Monaco diff
      // editor; without one (untracked / new file) → plain editor.
      // Conflicted files skip the diff editor so they open in the plain
      // path, where the 3-way merge editor takes over (T-060 follow-up).
      const isConflicted = gitDecorationsRef.current.get(toPosix(filePath)) === 'conflicted';
      if (showChangedOnlyRef.current && !isConflicted) {
        if (!gitBaselinesRef.current.has(filePath)) {
          const relPath = filePath.startsWith(workingDirectory)
            ? filePath.slice(workingDirectory.length).replace(/^\/+/, '')
            : filePath;
          try {
            const fromHead = await window.api.getGitFileAtHead(workingDirectory, relPath);
            gitBaselinesRef.current.set(filePath, fromHead);
          } catch {
            gitBaselinesRef.current.set(filePath, null);
          }
          if (gen !== mountGenRef.current) return;
        }
        const baseline = gitBaselinesRef.current.get(filePath) ?? null;
        if (baseline !== null) {
          setMonacoDiffPath(filePath);
          setMonacoPath(null);
          return;
        }
      }
      // Plain Monaco editor (no diff).
      setMonacoDiffPath(null);
      setMonacoPath(filePath);
      return; // skip the CodeMirror mount entirely
    }
    setMonacoPath(null);
    setMonacoDiffPath(null);

    if (!editorRef.current) return;

    const lang = getLanguageExtension(fileName(filePath));
    const thisPath = filePath;

    // When the "show changed only" filter is on, fetch the file's
    // HEAD baseline once per path and feed it to CodeMirror's
    // `unifiedMergeView`. `git show` failure (untracked file, no
    // HEAD, binary blob) -> null cached; the merge view is skipped
    // and the file renders as a normal editor. The cache is
    // invalidated on a manual tree refresh below.
    let baseline: string | null = null;
    if (showChangedOnlyRef.current) {
      if (!gitBaselinesRef.current.has(thisPath)) {
        const relPath = thisPath.startsWith(workingDirectory)
          ? thisPath.slice(workingDirectory.length).replace(/^\/+/, '')
          : thisPath;
        try {
          const fromHead = await window.api.getGitFileAtHead(workingDirectory, relPath);
          gitBaselinesRef.current.set(thisPath, fromHead);
        } catch {
          gitBaselinesRef.current.set(thisPath, null);
        }
        if (gen !== mountGenRef.current) return;
      }
      baseline = gitBaselinesRef.current.get(thisPath) ?? null;
    }

    const state = EditorState.create({
      doc: content,
      extensions: [
        basicSetup,
        oneDark,
        // Inline diff view against HEAD. Only enabled when both the
        // toggle is on *and* we got a baseline back from git — an
        // untracked file with no HEAD entry renders normally.
        ...(showChangedOnlyRef.current && baseline !== null
          ? [unifiedMergeView({ original: baseline, mergeControls: false }), changeMarkersPlugin]
          : []),
        // T-027 blame gutter. Only included when blame is toggled on
        // for this path. The empty-array fallback (built into
        // `blameGutter`) makes this a no-op otherwise.
        ...(blameEnabledRef.current.has(thisPath) && blameDataByPathRef.current.has(thisPath)
          ? [blameGutter(blameDataByPathRef.current.get(thisPath)!, (sha) => {
            const name = thisPath.split('/').pop() || thisPath;
            const relPath = thisPath.startsWith(workingDirectory)
              ? thisPath.slice(workingDirectory.length).replace(/^\/+/, '')
              : thisPath;
            setHistoryFile({ path: relPath, name, initialSha: sha });
          })]
          : []),
        // T-046 sticky scroll. Plugin no-ops when the open file's
        // language doesn't expose scope nodes (plain text, JSON, etc.),
        // so it's safe to include for every buffer.
        ...(stickyScrollEnabledRef.current ? [stickyScroll()] : []),
        ...(Array.isArray(lang) ? lang : [lang]),
        keymap.of([
          { key: 'Mod-s', run: () => { handleSave(); return true; } },
          { key: 'Mod-Shift-s', run: () => { handleSaveAs(); return true; } },
          { key: 'Shift-Alt-f', run: () => { handleFormat(); return true; } },
          // T-047 font-size shortcuts. `Mod-+` is the same physical
          // key as `Mod-=` on a US layout; both are bound so users
          // who hit Shift can still bump up.
          { key: 'Mod-=', run: () => { onAdjustEditorFontSizeRef.current?.(+1); return true; } },
          { key: 'Mod-+', run: () => { onAdjustEditorFontSizeRef.current?.(+1); return true; } },
          { key: 'Mod--', run: () => { onAdjustEditorFontSizeRef.current?.(-1); return true; } },
          { key: 'Mod-0', run: () => { onAdjustEditorFontSizeRef.current?.(0); return true; } },
          // Cmd+C/X/V are handled natively: the Edit-menu clipboard roles
          // (focus-aware; see main.ts) fire real copy/cut/paste DOM events,
          // which CodeMirror 6 handles on its own. No manual bindings needed.
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          const baseline = savedContentRef.current.get(thisPath);
          const matchesSaved = baseline !== undefined && update.state.doc.toString() === baseline;
          setModifiedSet((s) => {
            if (matchesSaved) {
              if (!s.has(thisPath)) return s;
              const n = new Set(s); n.delete(thisPath); return n;
            }
            if (s.has(thisPath)) return s;
            return new Set(s).add(thisPath);
          });
        }),
        EditorView.theme({
          // T-047 — driven by --cm-editor-font-size on :root.
          // Background uses --c-base so the editor matches the agent
          // terminal's background exactly (same Catppuccin Mocha
          // surface). Gutters get the same so the line-number column
          // doesn't look like a different surface.
          '&': {
            height: '100%',
            fontSize: 'var(--cm-editor-font-size, 13px)',
            backgroundColor: 'var(--c-base)',
            color: 'var(--c-text)',
          },
          '.cm-scroller': { overflow: 'auto', backgroundColor: 'var(--c-base)' },
          '.cm-content': { fontFamily: "'Menlo', 'Monaco', 'Courier New', monospace", caretColor: 'var(--c-rosewater)' },
          // Gutters: cover both the container and each individual
          // gutter element because oneDark colours `.cm-gutter`
          // separately and would otherwise show through.
          '.cm-gutters': {
            backgroundColor: 'var(--c-base)',
            color: 'var(--c-overlay0)',
            borderRight: '1px solid var(--c-surface0)',
          },
          '.cm-gutter': { backgroundColor: 'var(--c-base)' },
          '.cm-lineNumbers': { backgroundColor: 'var(--c-base)' },
          '.cm-foldGutter': { backgroundColor: 'var(--c-base)' },
          '.cm-gutterElement': { backgroundColor: 'transparent' },
          '.cm-activeLine': { backgroundColor: 'var(--c-surface0)' },
          '.cm-activeLineGutter': { backgroundColor: 'var(--c-surface0)' },

          // ── Search panel (Cmd+F / Cmd+Shift+F) — match app aesthetic ──
          '.cm-panels': {
            background: 'var(--c-mantle)',
            color: 'var(--c-text)',
            fontFamily: 'inherit',
          },
          '.cm-panels.cm-panels-top': {
            borderBottom: '1px solid var(--c-surface1)',
          },
          '.cm-panels.cm-panels-bottom': {
            borderTop: '1px solid var(--c-surface1)',
          },
          '.cm-panel.cm-search': {
            padding: '8px 36px 8px 10px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            position: 'relative',
          },
          '.cm-panel.cm-search input.cm-textfield': {
            background: 'var(--c-base)',
            border: '1px solid var(--c-surface1)',
            borderRadius: '6px',
            color: 'var(--c-text)',
            padding: '4px 8px',
            fontSize: '12px',
            fontFamily: 'inherit',
            margin: 0,
            height: '26px',
            outline: 'none',
            transition: 'border-color 100ms',
          },
          '.cm-panel.cm-search input.cm-textfield:focus': {
            borderColor: 'var(--c-overlay1)',
          },
          '.cm-panel.cm-search button': {
            background: 'transparent',
            border: '1px solid var(--c-surface1)',
            borderRadius: '6px',
            color: 'var(--c-text)',
            padding: '0 10px',
            fontSize: '11px',
            fontWeight: '500',
            fontFamily: 'inherit',
            cursor: 'pointer',
            height: '26px',
            margin: 0,
            textTransform: 'none',
            transition: 'background 100ms, border-color 100ms',
          },
          '.cm-panel.cm-search button:hover': {
            background: 'rgba(255, 255, 255, 0.05)',
            borderColor: 'var(--c-surface2)',
          },
          '.cm-panel.cm-search label': {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            fontSize: '11px',
            color: 'var(--c-subtext0)',
            cursor: 'pointer',
            margin: '0 2px',
          },
          '.cm-panel.cm-search label input[type="checkbox"]': {
            margin: 0,
            cursor: 'pointer',
          },
          '.cm-panel.cm-search button[name="close"]': {
            position: 'absolute',
            top: '6px',
            right: '6px',
            width: '22px',
            height: '22px',
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: 'var(--c-overlay0)',
            fontSize: '18px',
            lineHeight: '20px',
            borderRadius: '4px',
          },
          '.cm-panel.cm-search button[name="close"]:hover': {
            color: 'var(--c-text)',
            background: 'rgba(255, 255, 255, 0.06)',
            borderColor: 'transparent',
          },

          // ── Search match highlights inside the editor ──
          '.cm-searchMatch': {
            background: 'color-mix(in srgb, var(--c-yellow) 25%, transparent)',
            borderRadius: '2px',
          },
          '.cm-searchMatch-selected': {
            background: 'color-mix(in srgb, var(--c-yellow) 50%, transparent)',
            outline: '1px solid var(--c-yellow)',
          },
        }),
      ],
    });

    viewRef.current = new EditorView({ state, parent: editorRef.current });

    // Jump to the requested line (1-based, clamped to the doc range)
    // when the caller asked for a specific row — e.g. a click on
    // `file.py:254-273` in the agent terminal.
    if (gotoLine && gotoLine > 0) {
      try {
        const view = viewRef.current;
        const clamped = Math.min(view.state.doc.lines, Math.max(1, gotoLine));
        const lineInfo = view.state.doc.line(clamped);
        view.dispatch({
          selection: EditorSelection.cursor(lineInfo.from),
          scrollIntoView: true,
        });
        // Give scrollIntoView a frame to settle, then focus so the user
        // can start typing/navigating from the target row.
        requestAnimationFrame(() => view.focus());
      } catch {
        // best-effort — corrupt doc state shouldn't break the open.
      }
    }
  }, [handleSave, handleSaveAs, handleFormat]);

  // ── Tab management ───────────────────────────────────────────

  const openInTab = useCallback((filePath: string, forceNew: boolean, gotoLine?: number) => {
    if (isImageFile(fileName(filePath))) {
      // Images: always open directly, no tab reuse logic for modified check
    }

    const existingIdx = tabs.findIndex((t) => t.path === filePath);
    if (existingIdx >= 0) {
      // Tab already open — switch to it. Re-clicking the file that's
      // already active is a no-op (same as switchTab) so it doesn't
      // remount the editor through the loading transition.
      if (filePath === activePathRef.current && gotoLine === undefined) return;
      saveCurrentDoc();
      mountEditor(filePath, gotoLine);
      return;
    }

    const newTab: FileTab = { path: filePath, name: fileName(filePath) };

    if (forceNew || (activePathRef.current && modifiedSet.has(activePathRef.current))) {
      // Open in new tab (keep current modified tab)
      saveCurrentDoc();
      setTabs((t) => [...t, newTab]);
      mountEditor(filePath, gotoLine);
    } else if (tabs.length === 0) {
      // No tabs yet
      setTabs([newTab]);
      mountEditor(filePath, gotoLine);
    } else {
      // Reuse active tab (no modifications)
      saveCurrentDoc();
      const activePath = activePathRef.current;
      docCacheRef.current.delete(activePath || '');
      savedContentRef.current.delete(activePath || '');
      setTabs((t) => t.map((tab) => tab.path === activePath ? newTab : tab));
      mountEditor(filePath, gotoLine);
    }
  }, [tabs, modifiedSet, saveCurrentDoc, mountEditor]);

  const switchTab = useCallback((filePath: string) => {
    if (filePath === activePathRef.current) return;
    saveCurrentDoc();
    mountEditor(filePath);
  }, [saveCurrentDoc, mountEditor]);

  // Tabs to restore, captured up front so later parent re-renders (which
  // can keep handing us fresh-but-equal objects) don't re-trigger it.
  const initialTabsRef = useRef(initialTabs);
  const restoredTabsRef = useRef(false);

  // External open-file request (e.g. file link clicked in the agent
  // terminal). Opens in a new tab so we don't clobber unsaved work in the
  // active tab; if the file is already open we just switch to its tab.
  // Also drives the tree to expand the path and scroll the row into view.
  useEffect(() => {
    if (hidden) return;
    if (!pendingOpenPath) return;
    // The request can be what mounts this explorer. Let the remembered tabs
    // come back first, or the restore below would overwrite the new tab;
    // openInTab changes with `tabs`, which re-runs this effect.
    if (!restoredTabsRef.current && initialTabsRef.current?.paths?.length) return;
    openInTab(pendingOpenPath.path, true, pendingOpenPath.line);
    setRevealRequest({ path: pendingOpenPath.path, nonce: pendingOpenPath.nonce });
    onPendingOpenHandled?.();
  }, [hidden, pendingOpenPath, openInTab, onPendingOpenHandled]);

  // Restore tabs once on first mount.
  useEffect(() => {
    if (restoredTabsRef.current) return;
    const initial = initialTabsRef.current;
    if (!initial || !initial.paths || initial.paths.length === 0) return;
    restoredTabsRef.current = true;
    const restored: FileTab[] = initial.paths.map((p) => ({ path: p, name: fileName(p) }));
    setTabs(restored);
    const target = initial.activePath && initial.paths.includes(initial.activePath)
      ? initial.activePath
      : initial.paths[0];
    // Defer one frame so the editor's host div is in the DOM before
    // mountEditor tries to attach. Without this, the very first
    // restored buffer would be skipped (mountEditor early-returns when
    // `editorRef.current` is still null).
    requestAnimationFrame(() => {
      // An open-file request may already have put another file in front.
      if (!activePathRef.current) mountEditor(target);
    });
  }, [mountEditor]);

  // Emit the open-tab list whenever it changes so App.tsx can persist
  // it. Fires on activeTabPath flips too, so the next launch can land
  // on the same active file. Skip the restore-driven initial fire so
  // the persisted snapshot doesn't get nuked-then-rewritten on every
  // app launch.
  const lastEmittedTabsRef = useRef<string>('');
  useEffect(() => {
    if (!onTabsChange) return;
    const paths = tabs.map((t) => t.path);
    const key = JSON.stringify({ paths, activePath: activeTabPath ?? null });
    if (key === lastEmittedTabsRef.current) return;
    lastEmittedTabsRef.current = key;
    onTabsChange(paths, activeTabPath);
  }, [tabs, activeTabPath, onTabsChange]);

  const closeTab = useCallback((filePath: string) => {
    if (modifiedSet.has(filePath)) {
      setClosingTabPath(filePath);
      return;
    }
    doCloseTab(filePath);
  }, [modifiedSet]);

  // T-043 tab right-click ops. Close-others / close-to-right operate
  // on the snapshot of `tabs` taken when the menu was opened so
  // mid-iteration mutations don't drop the wrong ones.
  const closeOthers = useCallback((keepPath: string) => {
    const targets = tabs.map((t) => t.path).filter((p) => p !== keepPath);
    for (const p of targets) closeTab(p);
  }, [tabs, closeTab]);

  const closeToRight = useCallback((pivotPath: string) => {
    const idx = tabs.findIndex((t) => t.path === pivotPath);
    if (idx < 0) return;
    const targets = tabs.slice(idx + 1).map((t) => t.path);
    for (const p of targets) closeTab(p);
  }, [tabs, closeTab]);

  const closeAllTabs = useCallback(() => {
    for (const t of tabs.slice()) closeTab(t.path);
  }, [tabs, closeTab]);

  const doCloseTab = useCallback((filePath: string) => {
    docCacheRef.current.delete(filePath);
    savedContentRef.current.delete(filePath);
    setExcalidrawContent((m) => {
      if (!m.has(filePath)) return m;
      const n = new Map(m);
      n.delete(filePath);
      return n;
    });
    setModifiedSet((s) => { const n = new Set(s); n.delete(filePath); return n; });
    setTabs((prev) => {
      const next = prev.filter((t) => t.path !== filePath);
      if (activePathRef.current === filePath) {
        if (next.length > 0) {
          // Switch to neighbor tab
          const oldIdx = prev.findIndex((t) => t.path === filePath);
          const newIdx = Math.min(oldIdx, next.length - 1);
          mountEditor(next[newIdx].path);
        } else {
          // No tabs left
          if (viewRef.current) { viewRef.current.destroy(); viewRef.current = null; }
          activePathRef.current = null;
          setActiveTabPath(null);
        }
      }
      return next;
    });
  }, [mountEditor]);

  // Close-tab dialog handlers
  const handleCloseTabSave = useCallback(async () => {
    if (!closingTabPath) return;
    // Save the file being closed
    const content = docCacheRef.current.get(closingTabPath);
    if (content !== undefined) {
      await window.api.saveFile(closingTabPath, content);
    }
    const p = closingTabPath;
    setClosingTabPath(null);
    doCloseTab(p);
  }, [closingTabPath, doCloseTab]);

  const handleCloseTabDiscard = useCallback(() => {
    if (!closingTabPath) return;
    const p = closingTabPath;
    setModifiedSet((s) => { const n = new Set(s); n.delete(p); return n; });
    setClosingTabPath(null);
    doCloseTab(p);
  }, [closingTabPath, doCloseTab]);

  // ── Tree file selection ──────────────────────────────────────

  const handleSelectFile = useCallback((filePath: string) => {
    openInTab(filePath, false);
  }, [openInTab]);

  // Stable identity for FileTreeNode's onRenameCancel — an inline arrow
  // would defeat the node memoization on every render.
  const handleRenameCancel = useCallback(() => setRenamingPath(null), []);

  // Keep cmd+click go-to-definition searching the ACTIVE profile's
  // working directory (the registration itself is global; only the
  // search root is per-view).
  useEffect(() => {
    if (!hidden) setDefinitionSearchRoot(workingDirectory);
  }, [hidden, workingDirectory]);

  // ── File operations ──────────────────────────────────────────

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: FileEntry) => {
    setCtxMenu({ x: e.clientX, y: e.clientY, entry });
  }, []);

  const handleTreeContextMenu = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.file-tree-item')) return;
    e.preventDefault();
    setCtxMenu({ x: e.clientX, y: e.clientY, entry: null });
  }, []);

  const handleCopy = useCallback(() => {
    if (ctxMenu?.entry) setClipboard(ctxMenu.entry.path);
    setCtxMenu(null);
  }, [ctxMenu]);

  const handleShowInFinder = useCallback(() => {
    if (ctxMenu?.entry) window.api.openInFinder(ctxMenu.entry.path);
    setCtxMenu(null);
  }, [ctxMenu]);

  // When the "show changed only" toggle flips while a file is open,
  // remount the editor so the unified merge view is attached
  // (`unifiedMergeView` is a fixed mount-time extension — easier to
  // remount than to live-reconfigure). Skip when no file is open or
  // when we're on a non-text view (image / markdown view mode) that
  // doesn't host CodeMirror.
  useEffect(() => {
    if (!activeTabPath) return;
    if (isImageFile(fileName(activeTabPath)) || isPdfFile(fileName(activeTabPath)) || isDocxFile(fileName(activeTabPath))) return;
    if (isMdFile(fileName(activeTabPath)) && mdViewModeRef.current.get(activeTabPath) === 'view') return;
    mountEditor(activeTabPath);
    // mountEditor is stable; activeTabPath bounce is intentional only on toggle.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showChangedOnly]);

  // Invalidate the baseline cache when the file tree refreshes so
  // re-opening a file re-fetches its HEAD content (e.g. after a commit).
  // BUT keep the currently-open diff's baseline: a plain working-tree
  // change (an agent editing the file) also triggers a refresh, and
  // blanking the baseline made the diff's `original` side empty — the
  // whole file flashed green until you switched away and back. Instead we
  // keep the open diff's HEAD content and re-fetch it asynchronously,
  // updating only if HEAD actually changed (so commits are still picked
  // up without the all-green flash). The working-tree side follows live
  // via MonacoDiffEditor's `modified` effect.
  useEffect(() => {
    const open = monacoDiffPathRef.current;
    const prev = open ? gitBaselinesRef.current.get(open) : undefined;
    gitBaselinesRef.current.clear();
    if (open && prev !== undefined) gitBaselinesRef.current.set(open, prev);
    if (!open) return;
    let cancelled = false;
    (async () => {
      const rel = open.startsWith(workingDirectory)
        ? open.slice(workingDirectory.length).replace(/^\/+/, '')
        : open;
      let head: string | null = null;
      try { head = await window.api.getGitFileAtHead(workingDirectory, rel); } catch { head = null; }
      if (cancelled) return;
      if (head !== gitBaselinesRef.current.get(open)) {
        gitBaselinesRef.current.set(open, head);
        setDiffBaselineTick((t) => t + 1);
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey, workingDirectory]);

  // T-027: toggle the blame gutter for the active tab. On first
  // enable we fetch via `git blame --line-porcelain`, cache it, and
  // remount the editor. Subsequent toggles reuse the cached data.
  // When the file's modified buffer drifts from disk the cached blame
  // is stale; we mark the file's blame as off in that case to avoid
  // visual misalignment — the user can re-enable after saving.
  const toggleBlame = useCallback(async () => {
    if (!activeTabPath) return;
    const enabled = blameEnabledRef.current.has(activeTabPath);
    if (enabled) {
      const next = new Set(blameEnabledRef.current);
      next.delete(activeTabPath);
      setBlameEnabled(next);
      mountEditor(activeTabPath);
      return;
    }
    const relPath = activeTabPath.startsWith(workingDirectory)
      ? activeTabPath.slice(workingDirectory.length).replace(/^\/+/, '')
      : activeTabPath;
    let data = blameDataByPathRef.current.get(activeTabPath);
    if (!data) {
      data = await window.api.gitBlameFile(workingDirectory, relPath);
      if (!data || data.length === 0) {
        // Likely outside a git repo or file untracked — surface a
        // soft no-op rather than spinning forever. The button doesn't
        // disable yet (V2: detect repo state up front).
        return;
      }
      setBlameDataByPath((prev) => new Map(prev).set(activeTabPath, data!));
    }
    const next = new Set(blameEnabledRef.current);
    next.add(activeTabPath);
    setBlameEnabled(next);
    mountEditor(activeTabPath);
  }, [activeTabPath, workingDirectory, mountEditor]);

  // Derived set of paths that should remain visible when
  // `showChangedOnly` is on: every changed file from gitDecorations
  // plus every ancestor folder up to workingDirectory. Folders that
  // contain no changes (and aren't on the path to any change) get
  // filtered out by FileTreeNode. Returns `null` when the filter is
  // off — FileTreeNode treats null as "show everything".
  const changedPathsFilter = useMemo<Set<string> | null>(() => {
    if (!showChangedOnly) return null;
    const base = toPosix(workingDirectory).replace(/\/+$/, '');
    const set = new Set<string>();
    for (const p of gitDecorations.keys()) {
      set.add(p);
      // Walk up the path, adding each ancestor folder until we hit
      // the working directory root. Without this, the tree filter
      // would hide the parent dirs and the file would be unreachable.
      let cursor = p;
      while (true) {
        const idx = cursor.lastIndexOf('/');
        if (idx <= 0) break;
        cursor = cursor.slice(0, idx);
        if (cursor === base) break;
        if (set.has(cursor)) break;
        set.add(cursor);
      }
    }
    return set;
  }, [showChangedOnly, gitDecorations, workingDirectory]);

  // T-026: open the file-history overlay for the right-clicked entry.
  // Only wired for files (not directories) via the ContextMenu prop.
  const handleShowHistory = useCallback(() => {
    if (ctxMenu?.entry && !ctxMenu.entry.isDirectory) {
      const relPath = ctxMenu.entry.path.startsWith(workingDirectory)
        ? ctxMenu.entry.path.slice(workingDirectory.length).replace(/^\/+/, '')
        : ctxMenu.entry.path;
      setHistoryFile({ path: relPath, name: ctxMenu.entry.name });
    }
    setCtxMenu(null);
  }, [ctxMenu, workingDirectory]);

  // Paste with an explicit target dir. Right-click "Paste" uses
  // `handlePaste` (below) which picks the target from the context
  // menu; the file-tree keyboard handler calls this directly to
  // skip the menu state.
  const pasteIntoDir = useCallback(async (targetDir: string) => {
    if (!clipboard) return;
    const name = clipboard.split('/').pop() || '';
    let destPath = `${targetDir}/${name}`;
    let i = 0;
    const baseName = name.replace(/(\.[^.]+)$/, '');
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
    while (await window.api.readFile(destPath) !== null || destPath === clipboard) {
      i++;
      destPath = `${targetDir}/${baseName} copy${i > 1 ? ` ${i}` : ''}${ext}`;
    }
    await window.api.copyFile(clipboard, destPath);
    refresh();
  }, [clipboard, refresh]);

  const handlePaste = useCallback(async () => {
    if (!clipboard) return;
    const targetDir = ctxMenu?.entry?.isDirectory
      ? ctxMenu.entry.path
      : ctxMenu?.entry
        ? parentDir(ctxMenu.entry.path)
        : workingDirectory;
    setCtxMenu(null);
    await pasteIntoDir(targetDir);
  }, [clipboard, ctxMenu, workingDirectory, pasteIntoDir]);

  const handleDelete = useCallback(() => {
    if (ctxMenu?.entry) setDeleteTarget(ctxMenu.entry);
    setCtxMenu(null);
  }, [ctxMenu]);

  // Keyboard Cmd+C / Cmd+V inside the file tree pane. The right-click
  // Copy / Paste menu items already work; this just makes the
  // matching shortcuts behave the same way. Cmd+C copies the path of
  // the currently-active tab (what the user has open in the editor);
  // Cmd+V pastes into that file's parent directory. Falls back to
  // the working directory when no tab is open.
  useEffect(() => {
    if (hidden) return;
    const handler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'c' && key !== 'v') return;
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      // Only intercept when the keystroke originated inside the tree
      // pane. Editor / CodeMirror / inputs / xterm all have their
      // own handling further up the chain.
      if (!target.closest('.file-tree-pane')) return;
      // Stay out of edit-in-place inputs (rename / new file/folder).
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
      if (key === 'c') {
        if (activeTabPath) {
          e.preventDefault();
          setClipboard(activeTabPath);
        }
      } else if (key === 'v') {
        if (clipboard) {
          e.preventDefault();
          const targetDir = activeTabPath ? parentDir(activeTabPath) : workingDirectory;
          pasteIntoDir(targetDir);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hidden, activeTabPath, clipboard, workingDirectory, pasteIntoDir]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    await window.api.deleteFile(deleteTarget.path);
    // Close tab if open
    const tabOpen = tabs.find((t) => t.path === deleteTarget.path);
    if (tabOpen) {
      setModifiedSet((s) => { const n = new Set(s); n.delete(deleteTarget.path); return n; });
      doCloseTab(deleteTarget.path);
    }
    setDeleteTarget(null);
    refresh();
  }, [deleteTarget, tabs, doCloseTab, refresh]);

  const handleRename = useCallback(() => {
    if (ctxMenu?.entry) setRenamingPath(ctxMenu.entry.path);
    setCtxMenu(null);
  }, [ctxMenu]);

  const handleRenameSubmit = useCallback(async (oldPath: string, newName: string) => {
    const dir = parentDir(oldPath);
    const newPath = `${dir}/${newName}`;
    await window.api.renameFile(oldPath, newPath);
    // Update tab if open
    setTabs((t) => t.map((tab) => tab.path === oldPath ? { path: newPath, name: newName } : tab));
    if (activePathRef.current === oldPath) {
      activePathRef.current = newPath;
      setActiveTabPath(newPath);
    }
    const cached = docCacheRef.current.get(oldPath);
    if (cached !== undefined) {
      docCacheRef.current.delete(oldPath);
      docCacheRef.current.set(newPath, cached);
    }
    const baseline = savedContentRef.current.get(oldPath);
    if (baseline !== undefined) {
      savedContentRef.current.delete(oldPath);
      savedContentRef.current.set(newPath, baseline);
    }
    setRenamingPath(null);
    refresh();
  }, [refresh]);

  const handleOpenNewTab = useCallback(() => {
    if (ctxMenu?.entry && !ctxMenu.entry.isDirectory) {
      openInTab(ctxMenu.entry.path, true);
    }
    setCtxMenu(null);
  }, [ctxMenu, openInTab]);

  const handleNewFile = useCallback(() => {
    const dir = ctxMenu?.entry?.isDirectory
      ? ctxMenu.entry.path
      : ctxMenu?.entry
        ? parentDir(ctxMenu.entry.path)
        : workingDirectory;
    setCreating({ type: 'file', dir });
    setCtxMenu(null);
  }, [ctxMenu, workingDirectory]);

  const handleNewDir = useCallback(() => {
    const dir = ctxMenu?.entry?.isDirectory
      ? ctxMenu.entry.path
      : ctxMenu?.entry
        ? parentDir(ctxMenu.entry.path)
        : workingDirectory;
    setCreating({ type: 'dir', dir });
    setCtxMenu(null);
  }, [ctxMenu, workingDirectory]);

  const handleCreateSubmit = useCallback(async (name: string) => {
    if (!creating) return;
    const fullPath = `${creating.dir}/${name}`;
    if (creating.type === 'dir') {
      await window.api.createDir(fullPath);
    } else if (creating.type === 'excalidraw') {
      // Make sure the new file ends in `.excalidraw` so isExcalidrawFile()
      // routes it to the Excalidraw editor on first open.
      const finalPath = isExcalidrawFile(name) ? fullPath : `${fullPath}.excalidraw`;
      await window.api.saveFile(finalPath, EMPTY_EXCALIDRAW);
    } else if (creating.type === 'md') {
      // Ensure a `.md` extension so it opens in the markdown view/editor.
      const finalPath = isMdFile(name) ? fullPath : `${fullPath}.md`;
      await window.api.createFile(finalPath);
    } else {
      await window.api.createFile(fullPath);
    }
    setCreating(null);
    refresh();
  }, [creating, refresh]);

  // Start a create flow from the "New…" dropdown and close the menu.
  const startCreate = useCallback((type: 'file' | 'dir' | 'excalidraw' | 'md') => {
    setCreating({ type, dir: workingDirectory });
    setCreateMenuPos(null);
  }, [workingDirectory]);

  // Stable identity — passed into the memoized FileTreeNode.
  const handleCreateCancel = useCallback(() => setCreating(null), []);

  // Close the "New…" dropdown on any outside click / Escape.
  useEffect(() => {
    if (!createMenuOpen) return;
    const close = () => setCreateMenuPos(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCreateMenuPos(null); };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [createMenuOpen]);

  const activeIsImage = activeTabPath ? isImageFile(fileName(activeTabPath)) : false;
  const activeIsPdf = activeTabPath ? isPdfFile(fileName(activeTabPath)) : false;
  const activeIsDocx = activeTabPath ? isDocxFile(fileName(activeTabPath)) : false;
  const activeIsMd = activeTabPath ? isMdFile(fileName(activeTabPath)) : false;
  const activeIsExcalidraw = activeTabPath ? isExcalidrawFile(fileName(activeTabPath)) : false;
  const activeIsModified = activeTabPath ? modifiedSet.has(activeTabPath) : false;
  // For markdown tabs: 'view' (default) renders the rendered markdown,
  // 'edit' mounts CodeMirror.
  const activeMdMode: 'view' | 'edit' = activeTabPath
    ? (mdViewMode.get(activeTabPath) ?? 'view')
    : 'view';
  const activeMdShowing = activeIsMd && activeMdMode === 'view';
  // Git-conflict state for the active Monaco file → drives the "C" mark,
  // the 3-way toggle, and which editor renders.
  const monacoConflicted = monacoPath ? gitDecorations.get(toPosix(monacoPath)) === 'conflicted' : false;
  const threeWayActive = monacoConflicted && !!monacoPath && !threeWayOff.has(monacoPath);

  // Toggle a markdown tab between view and edit. edit→view auto-saves
  // dirty content first; view→edit mounts CodeMirror with the latest
  // disk content. We update both the ref AND state so the next render
  // shows the new mode and any callback that reads `mdViewModeRef.current`
  // (notably `mountEditor`) sees it synchronously.
  const toggleMdMode = useCallback(async () => {
    if (!activeTabPath || !activeIsMd) return;
    const path = activeTabPath;
    const current = mdViewModeRef.current.get(path) ?? 'view';
    const next = current === 'view' ? 'edit' : 'view';
    if (next === 'view' && modifiedSet.has(path)) {
      // Auto-save before flipping to view so the rendered preview is
      // up-to-date. Works for either engine — CodeMirror reads the live
      // view, Monaco reads docCacheRef (see handleSave).
      await handleSave();
    }
    const updated = new Map(mdViewModeRef.current);
    updated.set(path, next);
    mdViewModeRef.current = updated;
    setMdViewMode(updated);
    if (next === 'edit') {
      // Mount the editor — needs a frame so the host div has flipped
      // back to display:block before we attach the editor.
      requestAnimationFrame(() => { mountEditor(path); });
    } else {
      // Leaving edit mode — tear down whichever editor was active.
      if (viewRef.current) {
        viewRef.current.destroy();
        viewRef.current = null;
      }
      // Monaco owns this path via monacoPath/monacoDiffPath; clear so the
      // rendered preview (not the Monaco host) shows in view mode.
      if (monacoPathRef.current === path) setMonacoPath(null);
      if (monacoDiffPathRef.current === path) setMonacoDiffPath(null);
      // Refresh the rendered content from the in-memory cache.
      const cached = docCacheRef.current.get(path);
      if (cached !== undefined) {
        setMdContent((m) => { const n = new Map(m); n.set(path, cached); return n; });
      }
    }
  }, [activeTabPath, activeIsMd, modifiedSet, handleSave, mountEditor]);

  // Directory of the active markdown file — the base that relative
  // image paths (![x](images/foo.svg)) resolve against.
  const activeMdDir = activeTabPath && isMdFile(fileName(activeTabPath))
    ? toPosix(activeTabPath).replace(/\/[^/]*$/, '')
    : null;

  // Memoise the markdown components prop — same trick as ReadmeViewer.
  // Inline components on every render would cause react-markdown to
  // remount custom blocks (notably MermaidBlock) and re-render their
  // SVGs from scratch each time the parent updates. Depending on
  // activeMdDir only changes identity when a DIFFERENT md file becomes
  // active — a full re-render is correct there anyway.
  const markdownComponents = useMemo(() => ({
    code(props: { className?: string; children?: React.ReactNode; inline?: boolean }) {
      const { className, children, ...rest } = props;
      const lang = /language-(\w+)/.exec(className ?? '')?.[1];
      if (lang === 'mermaid') {
        return <MermaidBlock code={String(children ?? '').trim()} />;
      }
      return <code className={className} {...rest}>{children}</code>;
    },
    // Local images: markdown refers to files relative to the document
    // (or by absolute path). The renderer can't load file paths
    // directly, so route them through the local-file:// protocol (the
    // same one profile icons use). http(s)/data URLs pass through.
    img(props: { src?: string; alt?: string; title?: string }) {
      const { src, alt, title } = props;
      let resolved = src ?? '';
      const isExternal = /^[a-z][a-z0-9+.-]*:/i.test(resolved) || resolved.startsWith('//');
      if (resolved && !isExternal) {
        let abs: string;
        if (resolved.startsWith('/')) {
          abs = resolved;
        } else if (activeMdDir) {
          // Join + normalize ./ and ../ segments.
          const parts = `${activeMdDir}/${resolved}`.split('/');
          const out: string[] = [];
          for (const p of parts) {
            if (p === '.' || (p === '' && out.length > 0)) continue;
            if (p === '..') out.pop();
            else out.push(p);
          }
          abs = out.join('/');
        } else {
          abs = resolved;
        }
        resolved = `local-file://${encodeURI(abs)}`;
      }
      return <img className="file-md-img" src={resolved} alt={alt ?? ''} title={title} />;
    },
  }), [activeMdDir]);

  // Keep the application Edit menu (main process) in sync with what's actually
  // editable here: text-file open ⇒ items enabled; modified ⇒ Save enabled too.
  // Skip when hidden so a background FileExplorer doesn't fight the visible
  // one for the menu state.
  useEffect(() => {
    if (hidden) return;
    window.api.setEditMenuState({
      hasFile: !!activeTabPath && !activeIsImage && !activeIsPdf && !activeIsDocx,
      canSave: !!activeTabPath && !activeIsImage && !activeIsPdf && !activeIsDocx && activeIsModified,
    });
  }, [hidden, activeTabPath, activeIsImage, activeIsPdf, activeIsDocx, activeIsModified]);

  // Handle clicks coming back from the Edit menu in the application menu.
  // CodeMirror's basicSetup already binds Cmd+Z / Cmd+F / etc. to the editor,
  // so this only runs when the user clicks the menu item itself. Hidden
  // instances ignore menu clicks so they don't act on the visible one's
  // behalf.
  useEffect(() => {
    if (hidden) return;
    const unsub = window.api.onEditMenuAction(async (action: EditMenuAction) => {
      if (action === 'save') { handleSave(); return; }
      if (action === 'saveAs') { handleSaveAs(); return; }
      // Editor functions — work under both Monaco (default) and CodeMirror
      // via the handlers' own engine branching, so they run before the
      // CodeMirror-only `viewRef` guard below.
      if (action === 'find') { openFindReplace(); return; }
      if (action === 'format') { handleFormat(); return; }
      if (action === 'reveal') { revealActiveInTree(); return; }
      if (action === 'blame') { toggleBlame(); return; }

      const view = viewRef.current;
      if (!view) return;
      view.focus();

      if (action === 'undo') { undo(view); return; }
      if (action === 'redo') { redo(view); return; }
      if (action === 'selectAll') {
        view.dispatch({
          selection: EditorSelection.single(0, view.state.doc.length),
        });
        return;
      }

      const sel = view.state.selection.main;
      if (action === 'copy' || action === 'cut') {
        const text = view.state.sliceDoc(sel.from, sel.to);
        if (text) {
          try { await navigator.clipboard.writeText(text); } catch { /* ignore */ }
        }
        if (action === 'cut' && !sel.empty) {
          view.dispatch({
            changes: { from: sel.from, to: sel.to, insert: '' },
            selection: EditorSelection.cursor(sel.from),
            scrollIntoView: true,
          });
        }
        return;
      }
      if (action === 'paste') {
        let text = '';
        try { text = await navigator.clipboard.readText(); } catch { /* ignore */ }
        if (!text) return;
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: text },
          selection: EditorSelection.cursor(sel.from + text.length),
          scrollIntoView: true,
        });
        return;
      }
    });
    return unsub;
  }, [hidden, handleSave, handleSaveAs, openFindReplace, handleFormat, revealActiveInTree, toggleBlame]);

  return (
    <div
      className="file-explorer"
      style={hidden ? { display: 'none' } : undefined}
    >
      <div className="file-editor-pane">
        {/* Tab bar — tabs only. Action buttons live in the toolbar
            below the tab bar. */}
        <div className="file-tab-bar">
          <div className="file-tabs-scroll">
            {tabs.map((tab) => {
              const isActive = tab.path === activeTabPath;
              const isMod = modifiedSet.has(tab.path);
              const isConflicted = gitDecorations.get(toPosix(tab.path)) === 'conflicted';
              return (
                <div
                  key={tab.path}
                  className={`file-tab ${isActive ? 'file-tab-active' : ''}${isConflicted ? ' file-tab-conflicted' : ''}`}
                  onClick={() => {
                    // Reveal in the tree (expand ancestors + scroll the row
                    // into view) only for genuine mouse-driven tab SWITCHES —
                    // not re-clicks of the active tab, and deliberately not
                    // programmatic tab changes (open-from-tree, close-tab
                    // neighbor selection, find-in-files), which go through
                    // switchTab/mountEditor without this handler.
                    const wasActive = tab.path === activePathRef.current;
                    switchTab(tab.path);
                    if (!wasActive) setRevealRequest({ path: tab.path, nonce: Date.now() });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setTabCtxMenu({ x: e.clientX, y: e.clientY, path: tab.path });
                  }}
                  title={tab.path}
                >
                  <FileIcon filename={tab.name} isDirectory={false} />
                  {isConflicted && <span className="file-tab-conflict-badge" title="git conflict">C</span>}
                  <span className="file-tab-name">{tab.name}{isMod ? ' *' : ''}</span>
                  <button
                    className="file-tab-close"
                    onClick={(e) => { e.stopPropagation(); closeTab(tab.path); }}
                    title="Close"
                  >
                    <svg width="10" height="10" viewBox="0 0 14 14" fill="currentColor">
                      <path d="M1.7 0.3a1 1 0 00-1.4 1.4L5.6 7l-5.3 5.3a1 1 0 101.4 1.4L7 8.4l5.3 5.3a1 1 0 001.4-1.4L8.4 7l5.3-5.3a1 1 0 00-1.4-1.4L7 5.6 1.7 0.3z" />
                    </svg>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Floating editor controls — only the mode toggles that have no
            app-menu equivalent: diff collapse / side-by-side, the 3-way
            switch, and the markdown view/edit toggle. The old toolbar's
            actions (Save, Save As, Find, Format, Reveal, Blame) now live in
            the File / Edit menus, so the toolbar is gone. This sits in the
            editor's top-right corner, overlaying the content. */}
        {activeTabPath && !activeIsImage
          && ((monacoDiffPath && activeTabPath === monacoDiffPath) || monacoConflicted || activeIsMd) && (
          <div className="file-editor-float">
            {monacoDiffPath && activeTabPath === monacoDiffPath && (
              <>
                <button
                  className={`file-tab-action-btn${diffHideUnchanged ? ' is-active' : ''}`}
                  onClick={() => setDiffHideUnchanged((v) => !v)}
                  title={diffHideUnchanged ? 'Show full files' : `Collapse unchanged lines (show ~${diffContextLines} around each change)`}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 1.5v3M6 3l2-1.5L10 3" />
                    <path d="M8 14.5v-3M6 13l2 1.5L10 13" />
                    <path d="M2.5 8h11" />
                  </svg>
                </button>
                <button
                  className="file-tab-action-btn"
                  onClick={() => setDiffSideBySide((v) => !v)}
                  title={diffSideBySide ? 'Switch to inline diff' : 'Switch to side-by-side diff'}
                >
                  {diffSideBySide ? (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
                      <path d="M5 6h6M5 9h4" />
                    </svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2" y="2.5" width="5" height="11" rx="1" />
                      <rect x="9" y="2.5" width="5" height="11" rx="1" />
                    </svg>
                  )}
                </button>
              </>
            )}
            {monacoConflicted && (
              <button
                className={`file-tab-action-btn${threeWayActive ? ' is-active' : ''}`}
                onClick={() => {
                  if (!monacoPath) return;
                  setThreeWayOff((prev) => {
                    const n = new Set(prev);
                    if (threeWayActive) n.add(monacoPath); else n.delete(monacoPath);
                    return n;
                  });
                }}
                title={threeWayActive ? 'Switch to the normal editor' : 'Open as 3-way merge'}
              >
                3-way
              </button>
            )}
            {activeIsMd && (
              <button
                className={`file-tab-action-btn ${activeMdMode === 'edit' ? 'is-active' : ''}`}
                onClick={toggleMdMode}
                title={activeMdMode === 'view' ? 'Edit markdown source' : 'View rendered markdown'}
              >
                {activeMdMode === 'view' ? (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M11 1.5l3.5 3.5L5 14.5H1.5V11L11 1.5z" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1.5 8s2-5 6.5-5 6.5 5 6.5 5-2 5-6.5 5S1.5 8 1.5 8z" />
                    <circle cx="8" cy="8" r="2" />
                  </svg>
                )}
              </button>
            )}
          </div>
        )}

        {/* External-change conflict banner — visible when this tab's
            disk content changed while the user had unsaved edits. */}
        {activeTabPath && conflictPaths.has(activeTabPath) && (
          <div className="file-conflict-banner">
            <span className="file-conflict-msg">
              This file changed outside Vyb and your edits are unsaved.
            </span>
            <button
              className="file-conflict-btn"
              title="Write your version to disk, replacing the external change"
              onClick={() => {
                // handleSave writes the buffer over the disk version and
                // clears this path from conflictPaths itself.
                handleSave();
              }}
            >
              Overwrite disk
            </button>
            <button
              className="file-conflict-btn file-conflict-btn-secondary"
              title="Save your version to a new file; the original keeps the external change"
              onClick={() => {
                // On success the tab re-points to the new file and the
                // conflict entry is cleared inside handleSaveAs; a
                // cancelled dialog keeps the banner up.
                handleSaveAs();
              }}
            >
              Save mine as…
            </button>
            <button
              className="file-conflict-btn file-conflict-btn-secondary"
              title="Discard your edits and load the latest disk content"
              onClick={async () => {
                const path = activeTabPath;
                const diskContent = await window.api.readFile(path);
                if (diskContent === null) return;
                docCacheRef.current.set(path, diskContent);
                savedContentRef.current.set(path, diskContent);
                setModifiedSet((s) => { const n = new Set(s); n.delete(path); return n; });
                if (isMdFile(fileName(path))) {
                  setMdContent((m) => { const n = new Map(m); n.set(path, diskContent); return n; });
                }
                if (isExcalidrawFile(fileName(path))) {
                  setExcalidrawContent((m) => { const n = new Map(m); n.set(path, diskContent); return n; });
                }
                if (viewRef.current) {
                  const view = viewRef.current;
                  view.dispatch({
                    changes: { from: 0, to: view.state.doc.length, insert: diskContent },
                  });
                }
                monacoRef.current?.applyExternalReload(diskContent);
                setConflictPaths((prev) => { const n = new Set(prev); n.delete(path); return n; });
              }}
            >
              Update to latest
            </button>
          </div>
        )}

        {/* Editor area */}
        {activeTabPath && activeIsImage && (
          <div className="file-image-viewer">
            <img src={`local-file://${activeTabPath}`} alt={fileName(activeTabPath)} />
          </div>
        )}
        {/* PDF viewer — Chromium's built-in PDFium viewer takes over the
            iframe when the local-file:// response carries application/pdf
            (the protocol handler derives MIME from the extension). Gives
            zoom, paging, search, and print with zero dependencies. */}
        {activeTabPath && activeIsPdf && (
          <iframe
            className="file-pdf-viewer"
            src={`local-file://${encodeURI(activeTabPath)}`}
            title={fileName(activeTabPath)}
          />
        )}
        {/* Word viewer — docx-preview draws Word-like pages. keyed on the
            path so switching documents remounts cleanly. */}
        {activeTabPath && activeIsDocx && (
          <DocxViewer key={activeTabPath} path={activeTabPath} />
        )}
        {/* Markdown view mode — replaces the editor with rendered markdown.
            Editor host stays in the DOM (just hidden) so toggling back to
            edit can re-mount it without React tearing down the parent. */}
        {activeMdShowing && activeTabPath && (
          <div
            className="file-md-content"
            // Intercept link clicks. Without this, clicking any
            // relative link inside the rendered markdown bubbles up
            // to Electron's default action, which is to navigate the
            // entire BrowserWindow to that URL (file://...) — that
            // destroys the React app and shows the raw target file
            // as a plain page. Same logic as ReadmeViewer.
            onClick={(e) => {
              const a = (e.target as HTMLElement).closest('a');
              if (!a) return;
              e.preventDefault();
              const href = a.getAttribute('href');
              if (!href) return;
              if (href.startsWith('http://') || href.startsWith('https://')) {
                openLink(href); // Web tab when it's on, else the OS browser
                return;
              }
              if (href.startsWith('#')) {
                const id = href.slice(1).toLowerCase();
                const el = (e.currentTarget as HTMLElement).querySelector(
                  `[id="${id}"], [id="${id.replace(/ /g, '-')}"], [id="user-content-${id}"]`,
                );
                if (el) (el as HTMLElement).scrollIntoView({ behavior: 'smooth' });
                return;
              }
              if (!href.includes('://')) {
                const dir = activeTabPath.replace(/\/[^/]+$/, '');
                const resolved = `${dir}/${href}`.replace(/\/\.\//g, '/');
                window.dispatchEvent(
                  new CustomEvent('open-file-in-explorer', { detail: { path: resolved } }),
                );
              }
            }}
          >
            {/* The reading column is a separate element from the scroll
                container: `.readme-content`'s max-width + auto margins on
                the flex child itself stopped it stretching, so it always
                laid out at 800px and was clipped in narrow panes. */}
            {/* lang enables hyphenation in narrow tables; the reader's own
                language is the best guess for their documents. */}
            <div className="readme-content" lang={navigator.language || 'en'}>
              <ErrorBoundary label={`md:${activeTabPath}`} key={activeTabPath}>
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  rehypePlugins={[rehypeRaw, rehypeSanitize]}
                  components={markdownComponents}
                >
                  {mdContent.get(activeTabPath) ?? ''}
                </Markdown>
              </ErrorBoundary>
            </div>
          </div>
        )}
        {/* Excalidraw editor — same swap-with-CodeMirror pattern as the md
            view above. Keyed on the path so a tab switch fully remounts the
            canvas with fresh initialData (Excalidraw doesn't observe its
            initialData prop after mount). Gated on `excalidrawContent.has`
            so we never mount before the disk read finishes — mounting empty
            and then saving would otherwise wipe the file. */}
        {activeIsExcalidraw && activeTabPath && excalidrawContent.has(activeTabPath) && (
          <ExcalidrawEditor
            ref={excalidrawRef}
            key={activeTabPath}
            filePath={activeTabPath}
            initialContent={excalidrawContent.get(activeTabPath) ?? ''}
            savedBaseline={savedContentRef.current.get(activeTabPath) ?? ''}
            theme="dark"
            onModifiedChange={(modified) => {
              setModifiedSet((s) => {
                const has = s.has(activeTabPath);
                if (has === modified) return s;
                const n = new Set(s);
                if (modified) n.add(activeTabPath); else n.delete(activeTabPath);
                return n;
              });
            }}
            onSaveRequested={handleSave}
          />
        )}
        {/* Spike: Monaco host for the plain-file path. Keyed on the
            path so switching files remounts cleanly. Sits in the same
            slot as the CodeMirror host; the CM host is hidden while
            Monaco owns the active tab. */}
        {monacoPath && activeTabPath === monacoPath && !activeMdShowing && (
          <div className="file-editor-content" style={{ display: 'block' }}>
            {threeWayActive ? (
              <ThreeWayFileEditor
                key={`${monacoPath}:3way`}
                workingDirectory={workingDirectory}
                filePath={monacoPath}
                relPath={monacoPath.startsWith(workingDirectory) ? monacoPath.slice(workingDirectory.length).replace(/^\/+/, '') : monacoPath}
                initialContent={docCacheRef.current.get(monacoPath) ?? ''}
                savedContent={savedContentRef.current.get(monacoPath) ?? docCacheRef.current.get(monacoPath) ?? ''}
                language={monacoLanguageForFile(fileName(monacoPath))}
                fontSize={editorFontSize}
                onChange={(value, isDirty) => {
                  const p = monacoPath;
                  docCacheRef.current.set(p, value);
                  setModifiedSet((s) => {
                    const has = s.has(p);
                    if (isDirty === has) return s;
                    const n = new Set(s);
                    if (isDirty) n.add(p); else n.delete(p);
                    return n;
                  });
                }}
                onSave={handleSave}
                onStatusInfo={setEditorStatus}
              />
            ) : (
            <MonacoFileEditor
              key={monacoPath}
              ref={monacoRef}
              path={monacoPath}
              initialContent={docCacheRef.current.get(monacoPath) ?? ''}
              savedContent={savedContentRef.current.get(monacoPath) ?? docCacheRef.current.get(monacoPath) ?? ''}
              language={monacoLanguageForFile(fileName(monacoPath))}
              fontSize={editorFontSize}
              enableConflictLens
              blame={blameEnabled.has(monacoPath) ? blameDataByPath.get(monacoPath) : undefined}
              onBlameSelect={(sha) => {
                const name = monacoPath.split('/').pop() || monacoPath;
                const relPath = monacoPath.startsWith(workingDirectory)
                  ? monacoPath.slice(workingDirectory.length).replace(/^\/+/, '')
                  : monacoPath;
                setHistoryFile({ path: relPath, name, initialSha: sha });
              }}
              onChange={(value, isDirty) => {
                const p = monacoPath;
                docCacheRef.current.set(p, value);
                setModifiedSet((s) => {
                  const has = s.has(p);
                  if (isDirty === has) return s;
                  const n = new Set(s);
                  if (isDirty) n.add(p); else n.delete(p);
                  return n;
                });
              }}
              onSave={handleSave}
              onAdjustFontSize={onAdjustEditorFontSize}
              onStatusInfo={setEditorStatus}
              gotoLine={editorGoto && editorGoto.path === monacoPath ? editorGoto : null}
            />
            )}
          </div>
        )}
        {/* Spike: Monaco inline diff for the show-changed review path. */}
        {monacoDiffPath && activeTabPath === monacoDiffPath && !activeMdShowing && (
          <div className="file-editor-content" style={{ display: 'block' }}>
            <MonacoDiffEditor
              key={monacoDiffPath}
              path={monacoDiffPath}
              original={gitBaselinesRef.current.get(monacoDiffPath) ?? ''}
              modified={docCacheRef.current.get(monacoDiffPath) ?? ''}
              savedContent={savedContentRef.current.get(monacoDiffPath) ?? docCacheRef.current.get(monacoDiffPath) ?? ''}
              language={monacoLanguageForFile(fileName(monacoDiffPath))}
              fontSize={editorFontSize}
              sideBySide={diffSideBySide}
              hideUnchanged={diffHideUnchanged}
              contextLines={diffContextLines}
              onChange={(value, isDirty) => {
                const p = monacoDiffPath;
                docCacheRef.current.set(p, value);
                setModifiedSet((s) => {
                  const has = s.has(p);
                  if (isDirty === has) return s;
                  const n = new Set(s);
                  if (isDirty) n.add(p); else n.delete(p);
                  return n;
                });
              }}
              onSave={handleSave}
              onAdjustFontSize={onAdjustEditorFontSize}
              onStatusInfo={setEditorStatus}
              gotoLine={editorGoto && editorGoto.path === monacoDiffPath ? editorGoto : null}
            />
          </div>
        )}
        <div
          className="file-editor-content"
          ref={editorRef}
          style={{
            display: activeTabPath && !activeIsImage && !activeIsPdf && !activeIsDocx && !activeMdShowing && !activeIsExcalidraw
              && !(monacoPath && activeTabPath === monacoPath)
              && !(monacoDiffPath && activeTabPath === monacoDiffPath) ? 'block' : 'none',
          }}
        />
        {!activeTabPath && (
          <div className="file-editor-empty">
            {/* Large doc-with-fold glyph. Stroke uses currentColor so the
                .file-editor-empty color rule controls both the icon and
                the caption — keeps them tinted as one subtle unit. */}
            <svg
              className="file-editor-empty-icon"
              viewBox="0 0 64 64"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M14 6h26l12 12v38a2 2 0 0 1-2 2H14a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
              <path d="M40 6v12h12" />
              <path d="M20 30h24M20 38h24M20 46h16" />
            </svg>
            <span>Select a file to view</span>
          </div>
        )}

        {/* VS Code-style editor status bar — Ln/Col, encoding, EOL. Shown
            while a Monaco-backed text editor is active (plain, diff, or
            3-way; markdown edit mode included, rendered view excluded).
            Encoding is a fixed label: Vyb reads and writes files as UTF-8. */}
        {activeTabPath && !activeIsImage && !activeMdShowing
          && (activeTabPath === monacoPath || activeTabPath === monacoDiffPath) && (
          <div className="file-editor-statusbar">
            <span className="file-editor-statusbar-item">
              Ln {editorStatus?.line ?? 1}, Col {editorStatus?.column ?? 1}
            </span>
            <span className="file-editor-statusbar-item">UTF-8</span>
            <span className="file-editor-statusbar-item" title="End-of-line sequence">
              {editorStatus?.eol ?? 'LF'}
            </span>
          </div>
        )}
      </div>

      <div
        className={`file-tree-pane${treeAutoHide ? ' is-overlay' : ''}${treeAutoHide && treePeek ? ' is-peeking' : ''}`}
        style={{ width: treeWidth }}
        onMouseEnter={treeAutoHide ? onTreePointerEnter : undefined}
        onMouseLeave={treeAutoHide ? onTreePointerLeave : undefined}
      >
        {/* The tree's resize handle, on its left edge. */}
        <ResizeHandle direction="horizontal" onResize={handleTreeResize} onResizeEnd={handleTreeResizeEnd} />
        <div className="file-tree-header">
          <div className="file-tree-title">
            <span>Files</span>
            <button
              className={`file-tree-action-btn file-tree-title-toggle${showChangedOnly ? ' is-active' : ''}`}
              onClick={() => setShowChangedOnly((v) => !v)}
              title={showChangedOnly ? 'Show all files' : 'Show only files changed in git'}
            >
              {/* Diff / git glyph — two diagonal slashes through a doc */}
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 2h7l3 3v9H3z" />
                <path d="M5 7h6M5 10h4" />
              </svg>
            </button>
          </div>
          <div className="file-tree-actions">
            <button
              className="file-tree-action-btn"
              onClick={() => setCreating({ type: 'file', dir: workingDirectory })}
              title="New File"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="0.5">
                <path d="M4 1h5l4 4v9a1 1 0 01-1 1H4a1 1 0 01-1-1V2a1 1 0 011-1zm4.5 0v3.5H12" fill="none" />
                <path d="M7 8v4m-2-2h4" fill="none" strokeWidth="1.5" />
              </svg>
            </button>
            <button
              className="file-tree-action-btn"
              onClick={() => setCreating({ type: 'dir', dir: workingDirectory })}
              title="New Folder"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" strokeWidth="0.5">
                <path d="M1.5 3A1.5 1.5 0 013 1.5h3.3l1.2 1.5H13a1.5 1.5 0 011.5 1.5v8A1.5 1.5 0 0113 14H3a1.5 1.5 0 01-1.5-1.5V3z" fill="none" />
                <path d="M7 7v4m-2-2h4" fill="none" strokeWidth="1.5" />
              </svg>
            </button>
            {/* "New…" dropdown — file / folder / excalidraw / md. The
                standalone File + Folder buttons above stay for now. */}
            <div className="file-tree-create-dropdown">
              <button
                className={`file-tree-action-btn${createMenuOpen ? ' is-active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (createMenuOpen) { setCreateMenuPos(null); return; }
                  const r = e.currentTarget.getBoundingClientRect();
                  setCreateMenuPos({ top: r.bottom + 4, right: window.innerWidth - r.right });
                }}
                title="New…"
                aria-haspopup="menu"
                aria-expanded={createMenuOpen}
              >
                {/* plus glyph → "create" menu */}
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 3.5v9M3.5 8h9" />
                </svg>
              </button>
              {createMenuPos && (
                <div
                  className="file-context-menu file-tree-create-menu"
                  style={{ top: createMenuPos.top, right: createMenuPos.right }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button className="file-ctx-item" onClick={() => startCreate('file')}>New File</button>
                  <button className="file-ctx-item" onClick={() => startCreate('dir')}>New Folder</button>
                  <button className="file-ctx-item" onClick={() => startCreate('md')}>New Markdown</button>
                  <button className="file-ctx-item" onClick={() => startCreate('excalidraw')}>New Excalidraw</button>
                </div>
              )}
            </div>
          </div>
        </div>
        <div
          className="file-tree-list"
          onContextMenu={handleTreeContextMenu}
          onDragOver={handleRootDragOver}
          onDrop={handleRootDrop}
        >
          {creating && creating.dir === workingDirectory && (
            <CreateInputRow
              type={creating.type}
              paddingLeft={12}
              onSubmit={handleCreateSubmit}
              onCancel={handleCreateCancel}
            />
          )}
          {showChangedOnly && gitDecorations.size === 0 && (
            <div className="file-tree-empty">
              No git changes in this working tree.
            </div>
          )}
          {rootEntries
            .filter((entry) => showHiddenFiles || !entry.name.startsWith('.'))
            .map((entry) => (
            <FileTreeNode
              key={entry.path}
              entry={entry}
              depth={0}
              selectedPath={activeTabPath}
              onSelect={handleSelectFile}
              onContextMenu={handleContextMenu}
              renamingPath={renamingPath}
              onRenameSubmit={handleRenameSubmit}
              onRenameCancel={handleRenameCancel}
              refreshKey={refreshKey}
              revealRequest={revealRequest}
              dragHover={dragHover}
              onDragStartItem={handleDragStartItem}
              onDragOverItem={handleDragOverItem}
              onDropItem={handleDropItem}
              onDragEndItem={handleDragEndItem}
              gitDecorations={gitDecorations}
              showHiddenFiles={showHiddenFiles}
              changedPathsFilter={changedPathsFilter}
              creating={creating}
              onCreateSubmit={handleCreateSubmit}
              onCreateCancel={handleCreateCancel}
            />
          ))}
        </div>
      </div>
      {/* The rail is the tree's one control, always at the right edge.
          Click: toggle auto-hide. With auto-hide on, hovering it slides
          the tree out and moving away tucks it back. */}
      <button
        type="button"
        className={`file-tree-rail${treeAutoHide && treePeek ? ' is-active' : ''}`}
        onClick={() => setTreeAutoHideMode(!treeAutoHide)}
        onMouseEnter={treeAutoHide ? () => schedulePeek(true, TREE_PEEK_OPEN_MS) : undefined}
        onMouseLeave={treeAutoHide ? () => { if (!pointerInTreeRef.current && !treeHoldOpen) schedulePeek(false, TREE_PEEK_CLOSE_MS); } : undefined}
        title={treeAutoHide ? 'Files: hover to peek, click to keep the list open' : 'Files: click to auto-hide the list'}
        aria-label={treeAutoHide ? 'Keep the file list open' : 'Auto-hide the file list'}
        aria-pressed={treeAutoHide}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          {/* chevron points the way a click will move the tree */}
          <path d={treeAutoHide ? 'M10 4L6 8l4 4' : 'M6 4l4 4-4 4'} />
        </svg>
        <span className="file-tree-rail-label">Files</span>
      </button>

      {/* Context menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          entry={ctxMenu.entry}
          clipboard={clipboard}
          onClose={() => setCtxMenu(null)}
          onCopy={handleCopy}
          onPaste={handlePaste}
          onDelete={handleDelete}
          onRename={handleRename}
          onNewFile={handleNewFile}
          onNewDir={handleNewDir}
          onOpenNewTab={ctxMenu.entry && !ctxMenu.entry.isDirectory ? handleOpenNewTab : null}
          onShowHistory={ctxMenu.entry && !ctxMenu.entry.isDirectory ? handleShowHistory : null}
          onShowInFinder={ctxMenu.entry ? handleShowInFinder : null}
        />
      )}

      {/* T-045 format error toast */}
      {formatError && (
        <div className="file-format-toast">
          <span className="file-format-toast-label">Format failed</span>
          <code className="file-format-toast-msg">{formatError}</code>
          <button className="file-format-toast-close" onClick={() => setFormatError(null)} aria-label="Dismiss">×</button>
        </div>
      )}

      {/* T-043 tab right-click menu */}
      {tabCtxMenu && (() => {
        const target = tabs.find((t) => t.path === tabCtxMenu.path);
        if (!target) return null;
        const base = workingDirectory.replace(/\/+$/, '');
        const rel = target.path.startsWith(base) ? target.path.slice(base.length + 1) : target.path;
        const idx = tabs.findIndex((t) => t.path === tabCtxMenu.path);
        const canCloseRight = idx >= 0 && idx < tabs.length - 1;
        const canCloseOthers = tabs.length > 1;
        const close = () => setTabCtxMenu(null);
        return (
          <div
            className="file-context-menu file-tab-ctx-menu"
            style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button className="file-ctx-item" onClick={() => { closeTab(target.path); close(); }}>Close</button>
            <button className="file-ctx-item" disabled={!canCloseOthers} onClick={() => { closeOthers(target.path); close(); }}>Close Others</button>
            <button className="file-ctx-item" disabled={!canCloseRight} onClick={() => { closeToRight(target.path); close(); }}>Close to the Right</button>
            <button className="file-ctx-item" onClick={() => { closeAllTabs(); close(); }}>Close All</button>
            <div className="file-ctx-divider" />
            <button className="file-ctx-item" onClick={() => { window.api.openInFinder(target.path); close(); }}>Reveal in Finder</button>
            <div className="file-ctx-divider" />
            <button className="file-ctx-item" onClick={() => { navigator.clipboard.writeText(target.path).catch((): void => undefined); close(); }}>Copy Path</button>
            <button className="file-ctx-item" onClick={() => { navigator.clipboard.writeText(rel).catch((): void => undefined); close(); }}>Copy Relative Path</button>
          </div>
        );
      })()}

      {historyFile && (
        <FileHistoryView
          workingDirectory={workingDirectory}
          filePath={historyFile.path}
          fileName={historyFile.name}
          initialSha={historyFile.initialSha}
          onClose={() => setHistoryFile(null)}
        />
      )}

      {/* Delete confirmation */}
      {deleteTarget && (
        <div className="modal-overlay" onClick={() => setDeleteTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Delete {deleteTarget.isDirectory ? 'Folder' : 'File'}</h3>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, lineHeight: 1.5 }}>
                Are you sure you want to delete <strong>{deleteTarget.name}</strong>?
                {deleteTarget.isDirectory && ' This will delete all files inside it.'}
                <br /><span style={{ opacity: 0.6 }}>This cannot be undone.</span>
              </p>
            </div>
            <div className="modal-footer">
              <div className="modal-footer-right">
                <button className="cancel-btn" onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button className="delete-btn" onClick={handleConfirmDelete}>Delete</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Close tab with unsaved changes */}
      {closingTabPath && (
        <div className="modal-overlay" onClick={() => setClosingTabPath(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Unsaved Changes</h3>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: 13, lineHeight: 1.5 }}>
                <strong>{fileName(closingTabPath)}</strong> has unsaved changes.
              </p>
            </div>
            <div className="modal-footer">
              <button className="cancel-btn" onClick={() => setClosingTabPath(null)}>Cancel</button>
              <div className="modal-footer-right">
                <button className="delete-btn" onClick={handleCloseTabDiscard}>Discard</button>
                <button className="save-btn" onClick={handleCloseTabSave}>Save</button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
});
