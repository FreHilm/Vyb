// Shared xterm.js styling derived from AppSettings, so every terminal
// (agent, shell, parallel, Kanban TUI) renders with the same font.
import type { Terminal } from '@xterm/xterm';
import { ImageAddon } from '@xterm/addon-image';
import type { AppSettings } from '../../shared/types';

const IS_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/** Platform default when the user hasn't chosen a font. Menlo/Monaco only
 * exist on macOS; elsewhere let fontconfig/DirectWrite pick a real mono font
 * rather than falling through to Courier New. */
export const DEFAULT_TERMINAL_FONT_FAMILY = IS_MAC
  ? 'Menlo, Monaco, "Courier New", monospace'
  : '"JetBrains Mono", "DejaVu Sans Mono", "Cascadia Mono", Consolas, "Liberation Mono", monospace';

function quoteFamily(name: string): string {
  const n = name.trim();
  if (!n) return '';
  if (/^["'].*["']$/.test(n) || /^(monospace|serif|sans-serif)$/.test(n)) return n;
  return `"${n}"`;
}

/** Normalise a user-entered font list into a CSS font-family string that
 * always ends with a generic `monospace` fallback. */
export function resolveTerminalFontFamily(settings: Pick<AppSettings, 'terminalFontFamily'>): string {
  const raw = settings.terminalFontFamily?.trim();
  if (!raw) return DEFAULT_TERMINAL_FONT_FAMILY;
  const parts = raw.split(',').map(quoteFamily).filter(Boolean);
  if (!parts.includes('monospace')) parts.push('monospace');
  return parts.join(', ');
}

export function terminalFontOptions(settings: AppSettings) {
  return {
    fontFamily: resolveTerminalFontFamily(settings),
    lineHeight: settings.terminalLineHeight ?? 1,
    letterSpacing: settings.terminalLetterSpacing ?? 0,
  };
}

/** Stable string that changes whenever terminal font settings change —
 * use as a single useEffect dependency to restyle open terminals. */
export function terminalStyleKey(settings: AppSettings): string {
  return JSON.stringify([
    settings.terminalFontFamily ?? '',
    settings.terminalLineHeight ?? 1,
    settings.terminalLetterSpacing ?? 0,
  ]);
}

/** Inline image support (Sixel + iTerm IIP). Each terminal gets its own
 * image cache; keep it modest since Vyb can hold many terminals at once. */
export function loadImageAddon(terminal: Terminal): void {
  try {
    terminal.loadAddon(new ImageAddon({ storageLimit: 32, sixelSizeLimit: 16_000_000 }));
  } catch (err) {
    console.warn('[xterm] image addon failed to load:', err);
  }
}
