import { useEffect, useRef, useState } from 'react';
import { GitRepoInfo } from '../../shared/types';

interface RepoSwitcherProps {
  repos: GitRepoInfo[];
  /** Path of the repo currently driving the git views. */
  activePath: string;
  onSelect: (path: string) => void;
  /** Which way the menu opens — 'up' for the bottom status bar. */
  direction: 'up' | 'down';
}

/**
 * Repo switcher for multi-repo working directories. Rendered in both the
 * status bar and the git panel toolbar; both instances are driven by the
 * same App-level state, so switching in one place updates the other.
 * Renders nothing when there's only one repo to choose from.
 */
export function RepoSwitcher({ repos, activePath, onSelect, direction }: RepoSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (repos.length < 2) return null;

  const active = repos.find((r) => r.path === activePath);
  const activeName = active?.name ?? (activePath.split('/').pop() || activePath);

  return (
    <div className="repo-switcher" ref={rootRef}>
      <button
        className="repo-switcher-btn"
        title={`Repository: ${active?.path ?? activePath} — click to switch`}
        onClick={() => setOpen((o) => !o)}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
          <path d="M1.75 4.5v8h12.5v-6.5h-6l-1.5-2h-5z" />
        </svg>
        <span className="repo-switcher-name">{activeName}</span>
        <svg width="8" height="8" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          {direction === 'up' ? <path d="M4 10l4-4 4 4" /> : <path d="M4 6l4 4 4-4" />}
        </svg>
      </button>
      {open && (
        <div className={`split-button-menu repo-switcher-menu-${direction}`}>
          {repos.map((r) => (
            <button
              key={r.path}
              className={`split-button-menu-item ${r.path === activePath ? 'repo-switcher-item-active' : ''}`}
              title={r.path}
              onClick={() => {
                setOpen(false);
                if (r.path !== activePath) onSelect(r.path);
              }}
            >
              <span className="split-button-menu-label">{r.name}</span>
              <span className="split-button-menu-hint">{r.path.replace(/^\/Users\/[^/]+/, '~')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
