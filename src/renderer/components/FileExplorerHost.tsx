import { memo, useCallback, useRef, type ComponentProps } from 'react';
import { FileExplorer, type FileExplorerHandle } from './FileExplorer';

type ExplorerProps = Omit<ComponentProps<typeof FileExplorer>, 'ref'>;

interface FileExplorerHostProps extends ExplorerProps {
  viewKey: string;
  /** Must have a stable identity: a ref/callback that changes every render
   * would defeat the point of the memo below for the visible explorer. */
  onHandle: (viewKey: string, handle: FileExplorerHandle | null) => void;
}

/**
 * Keeps one view's FileExplorer cheap while it is in the background.
 *
 * App remembers the Files tab for every profile, so there can be dozens of
 * these. The explorer mounts the first time its view is shown, then stays
 * mounted (open tabs + unsaved edits live inside it).
 */
function FileExplorerHostInner({ viewKey, onHandle, ...explorerProps }: FileExplorerHostProps) {
  const shownRef = useRef(false);
  if (!explorerProps.hidden) shownRef.current = true;

  const handleRef = useCallback(
    (handle: FileExplorerHandle | null) => onHandle(viewKey, handle),
    [viewKey, onHandle],
  );

  if (!shownRef.current) return null;
  return <FileExplorer ref={handleRef} {...explorerProps} />;
}

/**
 * While hidden before and after, re-render only for changed values, not for
 * new callback identities. Values such as the folder still get through.
 * Callbacks can therefore be stale while hidden (and hidden explorers do
 * call them, e.g. when saved on quit), so they must not close over App state.
 */
function canSkipRender(prev: FileExplorerHostProps, next: FileExplorerHostProps): boolean {
  if (!prev.hidden || !next.hidden) return false;
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof FileExplorerHostProps>;
  for (const key of keys) {
    const a = prev[key];
    const b = next[key];
    if (Object.is(a, b)) continue;
    if (typeof a === 'function' && typeof b === 'function') continue;
    return false;
  }
  return true;
}

export const FileExplorerHost = memo(FileExplorerHostInner, canSkipRender);
