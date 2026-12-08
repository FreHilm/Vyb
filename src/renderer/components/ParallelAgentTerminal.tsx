import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import '@xterm/xterm/css/xterm.css';
import { AppSettings, ParallelAgent } from '../../shared/types';
import { getTerminalTheme } from '../theme';
import { setupTerminalDrop, debouncedPtyResize, makeTerminalKeyHandler, settledFit, cancelSettledFit } from './TerminalPane';

interface Props {
  agent: ParallelAgent;
  settings: AppSettings;
  hidden: boolean;
  /** When set (split mode), this terminal is the LEFT pane: it takes this
   * width % and a negative flex order so it sits ahead of the resize handle
   * and the right-pane overlay. Null = normal full-pane flex. */
  splitWidth?: number | null;
  /** Tiled view: the TiledGrid slot this session is shown in. While set,
   * the xterm element lives in the slot (regardless of `hidden`). */
  tileSlot?: HTMLDivElement | null;
  /** Whether this session is the focused view (selected, or focused tile).
   * Only a focused terminal takes keyboard focus when shown. */
  focused?: boolean;
}

interface TermState {
  terminal: Terminal;
  fitAddon: FitAddon;
  /** Non-React element xterm is opened into. This (never the React-owned
   * container div) is what gets moved between the pane and a tile slot. */
  termEl: HTMLDivElement;
  webglAddon?: WebglAddon;
}

/** Renders the xterm.js view for a single parallel-agent PTY (`parallel:<id>`).
 * Stays mounted while the agent is alive so switching to/from it preserves
 * scrollback and selection. */
export function ParallelAgentTerminal({ agent, settings, hidden, splitWidth = null, tileSlot = null, focused = false }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<TermState | null>(null);
  const ptyId = `parallel:${agent.id}`;
  const gpuMode = settings.gpuAcceleration;

  // WebGL only while visible — hidden sessions release their context so the
  // page stays under Chromium's ~16 context limit (matches TerminalPane).
  const activateWebgl = (t: TermState) => {
    if (gpuMode !== 'auto' || t.webglAddon) return;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (t.webglAddon === addon) t.webglAddon = undefined;
      });
      t.terminal.loadAddon(addon);
      t.webglAddon = addon;
    } catch {
      // canvas fallback
    }
  };
  const deactivateWebgl = (t: TermState) => {
    if (t.webglAddon) {
      t.webglAddon.dispose();
      t.webglAddon = undefined;
    }
  };

  // Create the terminal (re-created when appearance settings change).
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const theme = getTerminalTheme(settings.baseHue, settings.darkness, settings.textLightness);
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: settings.agentFontSize,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme,
      allowProposedApi: true,
      macOptionIsMeta: false,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);

    const termEl = document.createElement('div');
    termEl.className = 'parallel-agent-terminal-instance';
    container.appendChild(termEl);
    terminal.open(termEl);
    terminal.attachCustomKeyEventHandler(
      makeTerminalKeyHandler(terminal, (data) => window.api.sendInput(ptyId, data)),
    );
    setupTerminalDrop(termEl, (data) => window.api.sendInput(ptyId, data));

    terminal.onData((data) => window.api.sendInput(ptyId, data));

    const state: TermState = { terminal, fitAddon, termEl };
    termRef.current = state;
    // Fitting is owned by the placement effect below (guarded by the size
    // floor), so a hidden/mid-layout terminal never pushes 80×24 to the PTY.

    const unsub = window.api.onTerminalData(({ profileId, data }) => {
      if (profileId !== ptyId) return;
      const len = data.length;
      terminal.write(data, () => {
        window.api.ackTerminalData(ptyId, len);
      });
    });

    return () => {
      unsub();
      deactivateWebgl(state);
      terminal.dispose();
      termEl.remove();
      termRef.current = null;
    };
  }, [ptyId, settings.baseHue, settings.darkness, settings.agentFontSize, settings.gpuAcceleration]);

  // Placement: put termEl in the tile slot (tiled) or the pane container,
  // toggle WebGL by visibility, observe the current host for refits, and
  // focus when shown as the focused view. Declared after the creation
  // effect and sharing its settings deps, so it re-runs on re-creation.
  useEffect(() => {
    const t = termRef.current;
    const container = containerRef.current;
    if (!t || !container) return;
    const host = tileSlot ?? container;
    const visible = !!tileSlot || !hidden;

    if (t.termEl.parentElement !== host) {
      deactivateWebgl(t);
      host.appendChild(t.termEl);
    }
    if (visible) activateWebgl(t);
    else deactivateWebgl(t);
    if (!visible) return;

    // Fit floor — matches TerminalPane's 100×60 px.
    const fit = (): boolean => {
      if (host.clientWidth < 100 || host.clientHeight < 60) return false;
      t.fitAddon.fit();
      debouncedPtyResize(ptyId, t.terminal.cols, t.terminal.rows);
      return true;
    };
    let rafId: number | null = requestAnimationFrame(() => {
      if (fit() && focused && !host.contains(document.activeElement)) t.terminal.focus();
    });
    // Same deferred refit as the other terminals during divider drags.
    const fitKey = `${ptyId}:${tileSlot ? 'tile' : 'pane'}`;
    const observer = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => { settledFit(fitKey, () => { fit(); }); });
    });
    observer.observe(host);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      cancelSettledFit(fitKey);
      observer.disconnect();
    };
  }, [tileSlot, hidden, focused, ptyId, settings.baseHue, settings.darkness, settings.agentFontSize, settings.gpuAcceleration]);

  return (
    <div
      className="parallel-agent-terminal"
      style={
        hidden
          ? { display: 'none' }
          : splitWidth != null
            // Split-mode LEFT pane: fixed width + negative order so flex
            // places it ahead of the resize handle and the right overlay.
            ? { display: 'flex', flex: `0 0 ${splitWidth}%`, order: -2, flexDirection: 'column', minHeight: 0, overflow: 'hidden' }
            : { display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0 }
      }
    >
      <div ref={containerRef} className="parallel-agent-terminal-container" />
    </div>
  );
}
