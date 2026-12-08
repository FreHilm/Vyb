import { useEffect, useRef, useState } from 'react';
import { AppSettings, ExternalApp, AgentConfig, DEFAULT_AGENTS } from '../../shared/types';
import { DEFAULT_TERMINAL_FONT_FAMILY } from '../lib/terminal-style';

// Built-in agent IDs that cannot be deleted
const BUILTIN_AGENT_IDS = new Set(DEFAULT_AGENTS.map((a) => a.id));

// Agent logo icons keyed by agent ID
const AGENT_ICONS: Record<string, { viewBox: string; paths: string[]; color: string; stroke?: boolean }> = {
  // Claude: stylized starburst/asterisk
  claude: {
    viewBox: '0 0 16 16',
    color: '#d97757',
    stroke: true,
    paths: [
      'M8 1.5v4M8 10.5v4M1.5 8h4M10.5 8h4M3.4 3.4l2.8 2.8M9.8 9.8l2.8 2.8M12.6 3.4l-2.8 2.8M6.2 9.8l-2.8 2.8',
    ],
  },
  // Codex/OpenAI: simplified hexagonal knot
  codex: {
    viewBox: '0 0 16 16',
    color: '#10a37f',
    paths: [
      'M8 1L2.5 4.5v7L8 15l5.5-3.5v-7L8 1zm0 2.5L11 5.5v2L8 9.5 5 7.5v-2L8 3.5z',
    ],
  },
  // Gemini: four-pointed sparkle star
  gemini: {
    viewBox: '0 0 16 16',
    color: '#4285f4',
    paths: [
      'M8 0C8 4.4 4.4 8 0 8c4.4 0 8 3.6 8 8 0-4.4 3.6-8 8-8-4.4 0-8-3.6-8-8z',
    ],
  },
  // OpenCode: angle-bracket "code" mark
  opencode: {
    viewBox: '0 0 16 16',
    color: '#fbbf24',
    stroke: true,
    paths: [
      'M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4M9.2 3 6.8 13',
    ],
  },
  // Hermes (Nous Research): winged mark — remote agent over Telegram.
  'hermes-telegram': {
    viewBox: '0 0 16 16',
    color: '#8b5cf6',
    stroke: true,
    paths: [
      'M2 12.5c4.5 0 7-2 8-5.5M4 9c3 0 5-1.5 6.5-4M8.5 14c3-1 5-3.5 5.5-6.5',
    ],
  },
  // Plain terminal: prompt chevron in a window frame.
  terminal: {
    viewBox: '0 0 16 16',
    color: '#9ca3af',
    stroke: true,
    paths: [
      'M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
      'M4.5 6.5l2 1.5-2 1.5',
      'M8.5 10h3',
    ],
  },
};
import { hueToPreviewColor, applyTheme } from '../theme';
import { APP_ICONS, APP_ICON_LABELS } from '../icons';

interface SettingsDialogProps {
  settings: AppSettings;
  onSave: (settings: AppSettings) => void;
  onClose: () => void;
  batchGenerating: boolean;
  batchProgress: string;
  onBatchGenerate: () => void;
  profilesWithoutIcons: number;
}

type SettingsTab = 'appearance' | 'flames' | 'agents' | 'icons' | 'apps' | 'integrations' | 'ordna' | 'backup' | 'functions';

type IconModelProvider = 'openai' | 'gemini';
type IconModelOption = { id: string; label: string };

// Shown until the provider answers (or when there's no key). Provider
// model IDs churn — the live list from `listIconModels` is the source of
// truth; these are only sensible starting points.
const ICON_MODEL_FALLBACKS: Record<IconModelProvider, IconModelOption[]> = {
  openai: [
    { id: 'gpt-image-2.5-sunburst', label: 'gpt-image-2.5-sunburst' },
    { id: 'gpt-image-2.5-flare', label: 'gpt-image-2.5-flare' },
  ],
  gemini: [
    { id: 'gemini-3.1-flash-image', label: 'Nano Banana 2 (gemini-3.1-flash-image)' },
    { id: 'gemini-3-pro-image', label: 'Nano Banana Pro (gemini-3-pro-image)' },
    { id: 'gemini-2.5-flash-image', label: 'Nano Banana (gemini-2.5-flash-image)' },
  ],
};

/** Model picker that lists the image models the user's key can actually
 * use, so a provider retiring a model doesn't leave the app pointing at it. */
function IconModelSelect({ provider, apiKey, value, onChange }: {
  provider: IconModelProvider;
  apiKey: string;
  value: string;
  onChange: (model: string) => void;
}) {
  const [models, setModels] = useState<IconModelOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  useEffect(() => {
    setModels(null);
    setError(null);
    if (!apiKey) return;
    let cancelled = false;
    setLoading(true);
    window.api.listIconModels(provider, apiKey)
      .then((r) => {
        if (cancelled) return;
        setModels(r.models.length > 0 ? r.models : null);
        setError(r.error ?? (r.models.length === 0 ? 'The provider returned no image models for this key.' : null));
      })
      .catch((err: unknown) => { if (!cancelled) setError(String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [provider, apiKey, refreshNonce]);

  const live = models !== null;
  const options = models ?? ICON_MODEL_FALLBACKS[provider];
  const valueListed = options.some((o) => o.id === value);
  let hint: string;
  if (!apiKey) hint = 'Add an API key in the Integrations tab to list the models it can use.';
  else if (loading) hint = 'Asking the provider which image models this key can use…';
  else if (live) hint = `${options.length} image model${options.length === 1 ? '' : 's'} available to this key.`;
  else hint = `Couldn't list models: ${error ?? 'unknown error'}. Showing defaults.`;

  return (
    <div className="field">
      <span className="field-label">Model</span>
      <div className="field-row">
        <select
          className="field-select"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{ flex: 1 }}
        >
          {!valueListed && value && (
            <option value={value}>{value}{live ? ' (not available to this key)' : ''}</option>
          )}
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
        <button
          type="button"
          className="provider-btn"
          style={{ flex: '0 0 auto' }}
          onClick={() => setRefreshNonce((n) => n + 1)}
          disabled={!apiKey || loading}
          title="Ask the provider which image models this key can use"
        >
          Refresh
        </button>
      </div>
      <span className="field-hint">{hint}</span>
    </div>
  );
}

// Flip this to `true` to bring the Backup tab back. The BackupTab
// component + its IPC bindings + Export/Import buttons are all still in
// place — only the tab button and the panel render are gated.
const BACKUP_TAB_ENABLED = false;

function BackupTab() {
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState('');

  const handleExport = async () => {
    setExporting(true);
    setMessage('');
    try {
      const filePath = await window.api.exportBackup();
      if (filePath) {
        setMessage(`Exported to ${filePath}`);
      }
    } catch (err) {
      setMessage(`Export failed: ${err}`);
    } finally {
      setExporting(false);
    }
  };

  const handleImport = async () => {
    setImporting(true);
    setMessage('');
    try {
      const success = await window.api.importBackup();
      if (success) {
        setMessage('Imported successfully. Restart the app to apply changes.');
      }
    } catch (err) {
      setMessage(`Import failed: ${err}`);
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <span className="field-hint" style={{ marginBottom: 12 }}>
        Export or import your profiles, settings, layout, and generated icons as a ZIP file.
      </span>

      <div className="backup-actions">
        <button
          className="backup-btn"
          onClick={handleExport}
          disabled={exporting || importing}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1v9M5 7l3 3 3-3M2 12v2h12v-2" />
          </svg>
          {exporting ? 'Exporting...' : 'Export Backup'}
        </button>
        <button
          className="backup-btn"
          onClick={handleImport}
          disabled={exporting || importing}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 10V1M5 4l3-3 3 3M2 12v2h12v-2" />
          </svg>
          {importing ? 'Importing...' : 'Import Backup'}
        </button>
      </div>

      {message && (
        <div className="backup-message">{message}</div>
      )}

      <div className="field-hint" style={{ marginTop: 12 }}>
        <strong>Includes:</strong> profiles.json, settings.json, layout.json, and all generated icons.
      </div>
    </>
  );
}

export function SettingsDialog({
  settings,
  onSave,
  onClose,
  batchGenerating,
  batchProgress,
  onBatchGenerate,
  profilesWithoutIcons,
}: SettingsDialogProps) {
  const [tab, setTab] = useState<SettingsTab>('agents');
  const [baseHue, setBaseHue] = useState(settings.baseHue);
  const [darkness, setDarkness] = useState(settings.darkness);
  const [textLightness, setTextLightness] = useState(settings.textLightness);
  const [profileFontSize, setProfileFontSize] = useState(settings.profileFontSize);
  const [editorFontSize, setEditorFontSize] = useState(settings.editorFontSize ?? 12);
  const [fileTreeFontSize, setFileTreeFontSize] = useState(settings.fileTreeFontSize ?? 12);
  const [agentFontSize, setAgentFontSize] = useState(settings.agentFontSize);
  const [shellFontSize, setShellFontSize] = useState(settings.shellFontSize);
  const [profileFontWeight, setProfileFontWeight] = useState(settings.profileFontWeight);
  const [profileFontWeightBold, setProfileFontWeightBold] = useState(settings.profileFontWeightBold);
  const [agentFontWeight, setAgentFontWeight] = useState(settings.agentFontWeight);
  const [agentFontWeightBold, setAgentFontWeightBold] = useState(settings.agentFontWeightBold);
  const [shellFontWeight, setShellFontWeight] = useState(settings.shellFontWeight);
  const [shellFontWeightBold, setShellFontWeightBold] = useState(settings.shellFontWeightBold);
  const [terminalFontFamily, setTerminalFontFamily] = useState(settings.terminalFontFamily ?? '');
  const [terminalLineHeight, setTerminalLineHeight] = useState(settings.terminalLineHeight ?? 1);
  const [terminalLetterSpacing, setTerminalLetterSpacing] = useState(settings.terminalLetterSpacing ?? 0);
  const [iconProvider, setIconProvider] = useState(settings.iconProvider);
  const [geminiModel, setGeminiModel] = useState(settings.geminiModel);
  const [geminiApiKey, setGeminiApiKey] = useState(settings.geminiApiKey);
  const [openaiModel, setOpenaiModel] = useState(settings.openaiModel);
  const [openaiApiKey, setOpenaiApiKey] = useState(settings.openaiApiKey);
  const [iconPromptPrefix, setIconPromptPrefix] = useState(
    settings.iconPromptPrefix,
  );
  const [iconReferenceImage, setIconReferenceImage] = useState(
    settings.iconReferenceImage,
  );
  const [agents, setAgents] = useState<AgentConfig[]>(
    settings.agents?.length ? settings.agents : [...DEFAULT_AGENTS],
  );
  const [externalApps, setExternalApps] = useState<ExternalApp[]>(
    settings.externalApps || [],
  );
  const [navModifierKey, setNavModifierKey] = useState(settings.navModifierKey);
  // gpuAcceleration is forced to 'auto' on save — see save handler. No
  // local state needed since the picker UI was removed.
  const [flameIntensity, setFlameIntensity] = useState(settings.flameIntensity);
  const [flameSpread, setFlameSpread] = useState(settings.flameSpread);
  const [flameLength, setFlameLength] = useState(settings.flameLength);
  const [flameSpeed, setFlameSpeed] = useState(settings.flameSpeed);
  const [flamePreviewMode, setFlamePreviewMode] = useState<'working' | 'ready' | 'needs-input'>('working');
  const [editingAgentIdx, setEditingAgentIdx] = useState<number | null>(null);
  const [showAgentBadge, setShowAgentBadge] = useState(settings.showAgentBadge !== false);
  const [showActionLabels, setShowActionLabels] = useState(settings.showActionLabels === true);
  const [ordnaMode, setOrdnaMode] = useState<'web' | 'tui'>(settings.ordnaMode || 'web');
  const [ordnaHookPort, setOrdnaHookPort] = useState(settings.ordnaHookPort || 9876);
  const [ordnaHookInfo, setOrdnaHookInfo] = useState<{ url: string; port: number } | null>(null);
  const [parallelAgentAutoRun, setParallelAgentAutoRun] = useState(settings.parallelAgentAutoRun !== false);
  const [functionKanbanEnabled, setFunctionKanbanEnabled] = useState(settings.functionKanbanEnabled !== false);
  const [functionWebEnabled, setFunctionWebEnabled] = useState(settings.functionWebEnabled !== false);
  const [openLinksInVyb, setOpenLinksInVyb] = useState(settings.openLinksIn !== 'system');
  const [defaultSplitView, setDefaultSplitView] = useState(settings.defaultSplitView === true);
  const [showAuthorAvatars, setShowAuthorAvatars] = useState(settings.showAuthorAvatars !== false);
  const [formatOnSave, setFormatOnSave] = useState(settings.formatOnSave === true);
  const [trimWhitespaceOnSave, setTrimWhitespaceOnSave] = useState(settings.trimWhitespaceOnSave === true);
  const [finalNewlineOnSave, setFinalNewlineOnSave] = useState(settings.finalNewlineOnSave === true);
  const [editorStickyScroll, setEditorStickyScroll] = useState(settings.editorStickyScroll !== false);
  const [editorEngine, setEditorEngine] = useState<'codemirror' | 'monaco'>(settings.editorEngine ?? 'monaco');
  const [diffContextLines, setDiffContextLines] = useState(settings.diffContextLines ?? 6);
  const [showHiddenFiles, setShowHiddenFiles] = useState(settings.showHiddenFiles !== false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(settings.notificationsEnabled !== false);
  const [hotkeyHintsEnabled, setHotkeyHintsEnabled] = useState(settings.hotkeyHintsEnabled === true);
  const [webDefaultUrl, setWebDefaultUrl] = useState(settings.webDefaultUrl || 'https://duckduckgo.com/');
  const [pullStrategy, setPullStrategy] = useState<'merge' | 'rebase' | 'ask'>(settings.pullStrategy ?? 'merge');
  const [pushTagsStrategy, setPushTagsStrategy] = useState<'off' | 'reachable' | 'all'>(settings.pushTagsStrategy ?? 'off');

  useEffect(() => {
    window.api.getOrdnaHookInfo().then(setOrdnaHookInfo).catch((): void => undefined);
  }, []);

  // ── Live-preview theme changes ─────────────────────────────────
  // Re-applies the theme on every tweak so the user sees colour /
  // darkness / text lightness / typography / flame settings update
  // in the app behind the dialog as they drag the sliders. If they
  // close the dialog without saving, the cleanup effect snaps the
  // theme back to what it was on mount (the `originalRef` snapshot).
  // `savedRef` is flipped in the Save handler so the cleanup knows
  // not to revert when the user actually committed.
  const originalRef = useRef({
    baseHue: settings.baseHue,
    darkness: settings.darkness,
    textLightness: settings.textLightness,
    profileFontSize: settings.profileFontSize,
    profileFontWeight: settings.profileFontWeight,
    fileTreeFontSize: settings.fileTreeFontSize ?? 12,
    flameIntensity: settings.flameIntensity,
    flameSpread: settings.flameSpread,
    flameLength: settings.flameLength,
    flameSpeed: settings.flameSpeed,
  });
  const savedRef = useRef(false);

  useEffect(() => {
    applyTheme(baseHue, darkness, textLightness, profileFontSize, {
      intensity: flameIntensity,
      spread: flameSpread,
      length: flameLength,
      speed: flameSpeed,
    }, profileFontWeight);
  }, [
    baseHue, darkness, textLightness, profileFontSize, profileFontWeight,
    flameIntensity, flameSpread, flameLength, flameSpeed,
  ]);

  // Live-preview the file-tree font size (same pattern as applyTheme above).
  useEffect(() => {
    document.documentElement.style.setProperty('--file-tree-font-size', `${fileTreeFontSize}px`);
  }, [fileTreeFontSize]);

  useEffect(() => {
    return () => {
      if (savedRef.current) return;
      const o = originalRef.current;
      applyTheme(o.baseHue, o.darkness, o.textLightness, o.profileFontSize, {
        intensity: o.flameIntensity,
        spread: o.flameSpread,
        length: o.flameLength,
        speed: o.flameSpeed,
      }, o.profileFontWeight);
      document.documentElement.style.setProperty('--file-tree-font-size', `${o.fileTreeFontSize}px`);
    };
  }, []);

  const handleSave = () => {
    // Flag the cleanup effect that the user actually committed —
    // otherwise on unmount the theme would snap back to the pre-
    // dialog snapshot, undoing what was just saved.
    savedRef.current = true;
    onSave({
      ...settings,
      baseHue,
      darkness,
      textLightness,
      profileFontSize,
      editorFontSize: Math.max(8, Math.min(32, editorFontSize || 12)),
      fileTreeFontSize: Math.max(9, Math.min(20, fileTreeFontSize || 12)),
      agentFontSize,
      shellFontSize,
      profileFontWeight,
      profileFontWeightBold,
      agentFontWeight,
      agentFontWeightBold,
      shellFontWeight,
      shellFontWeightBold,
      terminalFontFamily: terminalFontFamily.trim(),
      terminalLineHeight: Math.max(0.8, Math.min(2, terminalLineHeight || 1)),
      terminalLetterSpacing: Math.max(-5, Math.min(10, terminalLetterSpacing || 0)),
      iconProvider,
      geminiModel,
      geminiApiKey,
      openaiModel,
      openaiApiKey,
      iconPromptPrefix,
      iconReferenceImage,
      agents,
      externalApps,
      navModifierKey,
      // Terminal rendering is locked to 'auto' — picker is hidden.
      gpuAcceleration: 'auto',
      flameIntensity,
      flameSpread,
      flameLength,
      flameSpeed,
      showAgentBadge,
      showActionLabels,
      ordnaMode,
      ordnaHookPort,
      parallelAgentAutoRun,
      functionKanbanEnabled,
      functionWebEnabled,
      openLinksIn: openLinksInVyb ? 'vyb' as const : 'system' as const,
      defaultSplitView,
      showAuthorAvatars,
      formatOnSave,
      trimWhitespaceOnSave,
      finalNewlineOnSave,
      editorStickyScroll,
      editorEngine,
      diffContextLines: Math.max(0, Math.min(99, Math.round(diffContextLines || 6))),
      showHiddenFiles,
      notificationsEnabled,
      hotkeyHintsEnabled,
      webDefaultUrl: webDefaultUrl.trim() || 'https://duckduckgo.com/',
      pullStrategy,
      pushTagsStrategy,
    });
  };

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  const previewBg = hueToPreviewColor(baseHue, darkness);

  return (
    <div className="modal-overlay" onClick={handleOverlayClick}>
      <div className="modal settings-modal">
        <div className="modal-header">
          <h3>Settings</h3>
          <button className="modal-close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
              <path d="M1.7 0.3a1 1 0 00-1.4 1.4L5.6 7l-5.3 5.3a1 1 0 101.4 1.4L7 8.4l5.3 5.3a1 1 0 001.4-1.4L8.4 7l5.3-5.3a1 1 0 00-1.4-1.4L7 5.6 1.7 0.3z" />
            </svg>
          </button>
        </div>

        <div className="settings-tabs">
          {/* Tabs sorted alphabetically by label. (Flames tab still hidden
              — see DEFAULT_SETTINGS. Backup tab is gated on BACKUP_TAB_ENABLED.) */}
          <button
            className={`settings-tab ${tab === 'agents' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('agents')}
          >
            Agents
          </button>
          <button
            className={`settings-tab ${tab === 'appearance' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('appearance')}
          >
            Appearance
          </button>
          <button
            className={`settings-tab ${tab === 'apps' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('apps')}
          >
            Apps
          </button>
          {BACKUP_TAB_ENABLED && (
            <button
              className={`settings-tab ${tab === 'backup' ? 'settings-tab-active' : ''}`}
              onClick={() => setTab('backup')}
            >
              Backup
            </button>
          )}
          <button
            className={`settings-tab ${tab === 'functions' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('functions')}
          >
            Functions
          </button>
          <button
            className={`settings-tab ${tab === 'icons' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('icons')}
          >
            Icons
          </button>
          <button
            className={`settings-tab ${tab === 'integrations' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('integrations')}
          >
            Integrations
          </button>
          <button
            className={`settings-tab ${tab === 'ordna' ? 'settings-tab-active' : ''}`}
            onClick={() => setTab('ordna')}
          >
            Kanban
          </button>
        </div>

        <div className="modal-body">
          {tab === 'functions' && (
            <>
              <p className="field-hint" style={{ marginBottom: 12 }}>
                Toggle optional features on or off. Disabling a function
                hides its tab from the command bar and closes any open
                view of that kind. Re-enable any time.
              </p>
              <label className="field field-row-toggle">
                <span className="field-label">Kanban</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={functionKanbanEnabled}
                    onChange={(e) => setFunctionKanbanEnabled(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                The Kanban tab embeds Ordna (web or TUI mode — configured under
                Settings → Kanban) so tasks dispatched from the board open
                directly in the agent.
              </span>
              <label className="field field-row-toggle">
                <span className="field-label">Split view by default</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={defaultSplitView}
                    onChange={(e) => setDefaultSplitView(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Open profiles in split view (agent on the left, editor on the
                right) the first time they&apos;re used. Once you toggle split for
                a profile, that choice is remembered and wins over this default.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Web</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={functionWebEnabled}
                    onChange={(e) => setFunctionWebEnabled(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                An in-app browser with back/forward/reload and an address bar.
                Each profile remembers its last URL.
              </span>

              {functionWebEnabled && (
                <>
                  <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                    <span className="field-label">Open links in built-in browser</span>
                    <label className="integration-toggle">
                      <input
                        type="checkbox"
                        checked={openLinksInVyb}
                        onChange={(e) => setOpenLinksInVyb(e.target.checked)}
                      />
                      <span className="toggle-slider" />
                    </label>
                  </label>
                  <span className="field-hint">
                    Links clicked in agent and shell terminals open in the Web
                    tab. Off: they open in your system browser instead.
                  </span>
                </>
              )}

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Show author avatars</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={showAuthorAvatars}
                    onChange={(e) => setShowAuthorAvatars(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Renders a gravatar (or coloured initials fallback) next to
                each commit in the Tree tab. Falls back to text-only when off.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Format on save</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={formatOnSave}
                    onChange={(e) => setFormatOnSave(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Runs Prettier on every Cmd+S save. Picks up the repo's
                local Prettier config when one exists.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Trim trailing whitespace on save</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={trimWhitespaceOnSave}
                    onChange={(e) => setTrimWhitespaceOnSave(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Strips spaces and tabs from line ends when saving.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Final newline on save</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={finalNewlineOnSave}
                    onChange={(e) => setFinalNewlineOnSave(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Ensures saved files end with a newline (matches the file&apos;s
                CRLF/LF style).
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Sticky scroll</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={editorStickyScroll}
                    onChange={(e) => setEditorStickyScroll(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Pins the current function / class declaration to the
                top of the editor while scrolling. Up to 3 nested
                scopes. Takes effect on next file open.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Use Monaco editor</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={editorEngine === 'monaco'}
                    onChange={(e) => setEditorEngine(e.target.checked ? 'monaco' : 'codemirror')}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                The VS Code (Monaco) editor backs the file view — code/text
                editing, the inline diff, blame, and markdown. On by default;
                turn off to fall back to the lighter CodeMirror editor.
                Reopen a file to apply.
              </span>

              {editorEngine === 'monaco' && (
                <>
                  <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                    <span className="field-label">Diff context lines</span>
                    <input
                      type="number"
                      min={0}
                      max={99}
                      value={diffContextLines}
                      onChange={(e) => setDiffContextLines(Number(e.target.value))}
                      style={{ width: 64 }}
                    />
                  </label>
                  <span className="field-hint">
                    Lines kept before and after each change when the diff's
                    "collapse unchanged lines" button is on. Default 6.
                  </span>
                </>
              )}

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Agent notifications</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={notificationsEnabled}
                    onChange={(e) => setNotificationsEnabled(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Show a desktop notification when an agent finishes a task or
                needs your input. Notifications are always skipped for the
                agent you're currently focused on.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Hotkey hints overlay</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={hotkeyHintsEnabled}
                    onChange={(e) => setHotkeyHintsEnabled(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Hold a modifier (⌘/⌃/⌥) to pop up a panel of the shortcuts
                available with it; adding modifiers narrows the list. Off by
                default. The numbered command-bar hints work regardless.
              </span>

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Show hidden files</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={showHiddenFiles}
                    onChange={(e) => setShowHiddenFiles(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                Shows dotfiles (`.gitignore`, `.env`, `.vscode/`,
                `.git/`, etc.) in the file tree. Toggling updates
                the tree live — no reload needed.
              </span>

              {functionWebEnabled && (
                <label className="field" style={{ marginTop: 12 }}>
                  <span className="field-label">Default page</span>
                  <input
                    type="text"
                    value={webDefaultUrl}
                    onChange={(e) => setWebDefaultUrl(e.target.value)}
                    placeholder="https://duckduckgo.com/"
                    spellCheck={false}
                  />
                  <span className="field-hint">
                    Loaded the first time a profile opens its Web tab.
                    Once the user navigates, that page is remembered per
                    profile and used in its place.
                  </span>
                </label>
              )}

              <label className="field" style={{ marginTop: 16 }}>
                <span className="field-label">Pull strategy</span>
                <select
                  value={pullStrategy}
                  onChange={(e) => setPullStrategy(e.target.value as 'merge' | 'rebase' | 'ask')}
                >
                  <option value="merge">Merge (git pull)</option>
                  <option value="rebase">Rebase (git pull --rebase)</option>
                  <option value="ask">Ask each time</option>
                </select>
                <span className="field-hint">
                  Controls what the panel's primary Pull button does. The
                  chevron dropdown always offers both. "Ask" leaves the
                  primary disabled so you pick on every click.
                </span>
              </label>

              <label className="field" style={{ marginTop: 12 }}>
                <span className="field-label">Push tags by default</span>
                <select
                  value={pushTagsStrategy}
                  onChange={(e) => setPushTagsStrategy(e.target.value as 'off' | 'reachable' | 'all')}
                >
                  <option value="off">Off — push commits only</option>
                  <option value="reachable">Reachable — --follow-tags</option>
                  <option value="all">All — --tags</option>
                </select>
                <span className="field-hint">
                  Controls what plain Push does about tags. The chevron
                  dropdown always exposes both explicit options regardless.
                </span>
              </label>
            </>
          )}
          {tab === 'appearance' && (
            <>
              <label className="field">
                <span className="field-label">
                  UI Base Color
                  {baseHue >= 360 ? ' — Grayscale' : ''}
                </span>
                <input
                  type="range"
                  className="hue-slider"
                  min="0"
                  max="360"
                  value={baseHue}
                  onChange={(e) => setBaseHue(Number(e.target.value))}
                />
              </label>

              <label className="field">
                <span className="field-label">Darkness</span>
                <input
                  type="range"
                  className="darkness-slider"
                  min="0"
                  max="80"
                  value={darkness}
                  onChange={(e) => setDarkness(Number(e.target.value))}
                />
              </label>

              <div
                style={{
                  height: 24,
                  borderRadius: 6,
                  background: previewBg,
                  border: '1px solid rgba(255,255,255,0.1)',
                }}
              />

              <label className="field">
                <span className="field-label">Text Brightness</span>
                <input
                  type="range"
                  className="text-lightness-slider"
                  min="0"
                  max="100"
                  value={textLightness}
                  onChange={(e) => setTextLightness(Number(e.target.value))}
                />
              </label>

              {/* Compact font table — three rows × three editable
                  columns. Size in px, Weight applies to ordinary text,
                  Bold applies when xterm draws bold. The sidebar row
                  ignores the Bold value (no bold text there) but it's
                  exposed for symmetry. */}
              <div className="field">
                <span className="field-label">Fonts</span>
                <table className="font-table">
                  <thead>
                    <tr>
                      <th />
                      <th>Size (px)</th>
                      <th>Weight</th>
                      <th>Bold</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Profile sidebar</td>
                      <td><input type="number" min={10} max={20} value={profileFontSize} onChange={(e) => setProfileFontSize(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={profileFontWeight} onChange={(e) => setProfileFontWeight(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={profileFontWeightBold} onChange={(e) => setProfileFontWeightBold(Number(e.target.value))} /></td>
                    </tr>
                    <tr>
                      <td>Agent terminal</td>
                      <td><input type="number" min={10} max={24} value={agentFontSize} onChange={(e) => setAgentFontSize(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={agentFontWeight} onChange={(e) => setAgentFontWeight(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={agentFontWeightBold} onChange={(e) => setAgentFontWeightBold(Number(e.target.value))} /></td>
                    </tr>
                    <tr>
                      <td>Shell terminal</td>
                      <td><input type="number" min={10} max={24} value={shellFontSize} onChange={(e) => setShellFontSize(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={shellFontWeight} onChange={(e) => setShellFontWeight(Number(e.target.value))} /></td>
                      <td><input type="number" min={100} max={900} step={100} value={shellFontWeightBold} onChange={(e) => setShellFontWeightBold(Number(e.target.value))} /></td>
                    </tr>
                    <tr>
                      <td>File tree (Files view)</td>
                      <td><input type="number" min={9} max={20} value={fileTreeFontSize} onChange={(e) => setFileTreeFontSize(Number(e.target.value))} /></td>
                      <td>—</td>
                      <td>—</td>
                    </tr>
                    <tr>
                      <td>Editor (Cmd+= / Cmd+- / Cmd+0)</td>
                      <td><input type="number" min={8} max={32} value={editorFontSize} onChange={(e) => setEditorFontSize(Number(e.target.value))} /></td>
                      <td>—</td>
                      <td>—</td>
                    </tr>
                  </tbody>
                </table>
                <span className="field-hint">
                  Weights are 100 (thin) → 900 (black) in 100-step increments — 400 = normal, 700 = bold.
                </span>
              </div>

              <div className="field">
                <span className="field-label">Terminal font</span>
                <input
                  type="text"
                  value={terminalFontFamily}
                  onChange={(e) => setTerminalFontFamily(e.target.value)}
                  placeholder={DEFAULT_TERMINAL_FONT_FAMILY}
                  spellCheck={false}
                  style={{ fontFamily: terminalFontFamily || undefined }}
                />
                <div className="field-row" style={{ marginTop: 8, gap: 12, alignItems: 'center' }}>
                  <label className="field-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Line height{' '}
                    <input type="number" min={0.8} max={2} step={0.05} value={terminalLineHeight}
                      onChange={(e) => setTerminalLineHeight(Number(e.target.value))} style={{ width: 70 }} />
                  </label>
                  <label className="field-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    Letter spacing (px){' '}
                    <input type="number" min={-5} max={10} step={0.5} value={terminalLetterSpacing}
                      onChange={(e) => setTerminalLetterSpacing(Number(e.target.value))} style={{ width: 70 }} />
                  </label>
                </div>
                <span className="field-hint">
                  Comma-separated font families, as installed on this system (e.g. "JetBrains Mono"). Empty = platform default. Applies to agent, shell and Kanban terminals.
                </span>
              </div>

              <div className="field">
                <span className="field-label">Quick Navigation Key</span>
                <div className="field-row">
                  <button
                    className={`provider-btn ${navModifierKey === 'meta' ? 'provider-btn-active' : ''}`}
                    onClick={() => setNavModifierKey('meta')}
                  >
                    {window.api.platform === 'darwin' ? 'Cmd' : 'Win'}
                  </button>
                  <button
                    className={`provider-btn ${navModifierKey === 'alt' ? 'provider-btn-active' : ''}`}
                    onClick={() => setNavModifierKey('alt')}
                  >
                    {window.api.platform === 'darwin' ? 'Option' : 'Alt'}
                  </button>
                </div>
                <span className="field-hint">
                  Hold to show navigation shortcuts over buttons
                </span>
              </div>

              {/* Terminal Rendering picker hidden — `auto` is always
                  forced (see `gpuAcceleration` initialisation below).
                  We still keep the underlying setting + render-pipeline
                  code so power users can override via settings.json if
                  they hit a WebGL bug. */}

              <label className="field field-row-toggle">
                <span className="field-label">Show agent logo on profiles</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={showAgentBadge}
                    onChange={(e) => setShowAgentBadge(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>

              <label className="field field-row-toggle">
                <span className="field-label">Show labels on toolbar buttons</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={showActionLabels}
                    onChange={(e) => setShowActionLabels(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
            </>
          )}

          {tab === 'flames' && (
            <>
              <div className="flame-preview-container">
                <div className="flame-preview-bar">
                  {(['working', 'ready', 'needs-input'] as const).map((mode) => {
                    const colors = { working: '#3b82f6', ready: '#22c55e', 'needs-input': '#eab308' };
                    const isAnimated = mode === 'working' || mode === 'needs-input';
                    const isCalm = mode === 'ready';
                    const intensityVal = 0.2 + (flameIntensity / 100) * 1.8;
                    const spreadVal = 0.2 + (flameSpread / 100) * 2.3;
                    const lengthVal = Math.round(6 + (flameLength / 100) * 54);
                    const speedVal = flameSpeed <= 50
                      ? 1 + (50 - flameSpeed) / 50 * 2
                      : 1 - (flameSpeed - 50) / 50 * 0.85;
                    return (
                      <div
                        key={mode}
                        className={`flame-preview-item ${flamePreviewMode === mode ? 'flame-preview-active' : ''}`}
                        onClick={() => setFlamePreviewMode(mode)}
                      >
                        <div className="flame-preview-profile">
                          <div
                            className={`flame-indicator ${isAnimated ? 'flame-animated' : isCalm ? 'flame-calm' : ''}`}
                            style={{
                              '--flame-color': colors[mode],
                              width: `${lengthVal}px`,
                              opacity: intensityVal,
                              '--flame-speed': `${speedVal}`,
                            } as React.CSSProperties}
                          >
                            <svg viewBox="0 0 24 60" preserveAspectRatio="none" fill="none"
                              style={{ transform: `scaleX(${spreadVal})`, transformOrigin: 'left center' }}
                            >
                              <rect className="flame-base" x="0" y="0" width="3" height="60" />
                              <path className="flame spike-1"  d="M3 0 L12 2 L3 5z" />
                              <path className="flame spike-2"  d="M3 4 L7 6.5 L3 8z" />
                              <path className="flame spike-3"  d="M3 7 L16 10 L3 14z" />
                              <path className="flame spike-4"  d="M3 13 L9 15 L3 18z" />
                              <path className="flame spike-5"  d="M3 17 L14 19.5 L3 23z" />
                              <path className="flame spike-6"  d="M3 22 L8 24.5 L3 28z" />
                              <path className="flame spike-7"  d="M3 26 L17 29.5 L3 33z" />
                              <path className="flame spike-8"  d="M3 32 L11 35 L3 38z" />
                              <path className="flame spike-9"  d="M3 37 L6 39 L3 42z" />
                              <path className="flame spike-10" d="M3 40 L15 43 L3 47z" />
                              <path className="flame spike-11" d="M3 46 L9 48.5 L3 52z" />
                              <path className="flame spike-12" d="M3 50 L18 53 L3 57z" />
                              <path className="flame spike-13" d="M3 56 L10 58 L3 60z" />
                            </svg>
                          </div>
                          <div className="flame-preview-icon" style={{ borderColor: colors[mode] + '44' }}>
                            <div className="flame-preview-dot" style={{ backgroundColor: colors[mode] }} />
                          </div>
                        </div>
                        <span className="flame-preview-label">
                          {mode === 'working' ? 'Working' : mode === 'ready' ? 'Ready' : 'Needs Input'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <label className="field">
                <span className="field-label">Intensity</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={flameIntensity}
                  onChange={(e) => setFlameIntensity(Number(e.target.value))}
                />
                <span className="field-hint">Brightness and opacity of the flames</span>
              </label>

              <label className="field">
                <span className="field-label">Spread</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={flameSpread}
                  onChange={(e) => setFlameSpread(Number(e.target.value))}
                />
                <span className="field-hint">How wide the flame spikes extend horizontally</span>
              </label>

              <label className="field">
                <span className="field-label">Length</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={flameLength}
                  onChange={(e) => setFlameLength(Number(e.target.value))}
                />
                <span className="field-hint">Width of the flame zone along the profile edge</span>
              </label>

              <label className="field">
                <span className="field-label">Speed</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={flameSpeed}
                  onChange={(e) => setFlameSpeed(Number(e.target.value))}
                />
                <span className="field-hint">Animation speed — slow breathing to rapid flicker</span>
              </label>
            </>
          )}

          {tab === 'agents' && (
            <>
              <span className="field-hint" style={{ marginBottom: 12 }}>
                AI agents available for profiles. Click edit to change command and arguments.
              </span>

              <div className="agent-list">
                {agents.map((agent, idx) => {
                  const isEditing = editingAgentIdx === idx;
                  const isBuiltin = BUILTIN_AGENT_IDS.has(agent.id);
                  const iconDef = AGENT_ICONS[agent.id];
                  return (
                    <div key={agent.id} className={`agent-card ${isEditing ? 'agent-card-editing' : ''}`}>
                      <div className="agent-card-header">
                        <div className="agent-card-icon" style={iconDef ? { color: iconDef.color } : undefined}>
                          {iconDef ? (
                            <svg width="20" height="20" viewBox={iconDef.viewBox}
                              fill={iconDef.stroke ? 'none' : 'currentColor'}
                              stroke={iconDef.stroke ? 'currentColor' : 'none'}
                              strokeWidth={iconDef.stroke ? '1.8' : '0'}
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              {iconDef.paths.map((d, i) => <path key={i} d={d} />)}
                            </svg>
                          ) : (
                            <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor">
                              <path d="M8 1a3 3 0 00-3 3v1H4a2 2 0 00-2 2v6a2 2 0 002 2h8a2 2 0 002-2V7a2 2 0 00-2-2h-1V4a3 3 0 00-3-3zm0 1.5A1.5 1.5 0 019.5 4v1h-3V4A1.5 1.5 0 018 2.5zM6 9a1 1 0 112 0 1 1 0 01-2 0zm4 0a1 1 0 112 0 1 1 0 01-2 0z" />
                            </svg>
                          )}
                        </div>
                        <div className="agent-card-info">
                          {isEditing ? (
                            <input
                              type="text"
                              className="agent-edit-input agent-edit-name"
                              value={agent.name}
                              onChange={(e) => {
                                const updated = [...agents];
                                updated[idx] = { ...agent, name: e.target.value };
                                setAgents(updated);
                              }}
                              placeholder="Agent name"
                              autoFocus
                            />
                          ) : (
                            <span className="agent-card-name">{agent.name || 'Unnamed'}</span>
                          )}
                          <span className="agent-card-cmd">
                            {agent.command}{agent.args.length > 0 ? ` ${agent.args.join(' ')}` : ''}
                          </span>
                        </div>
                        <div className="agent-card-actions">
                          <button
                            className="agent-action-btn"
                            onClick={() => setEditingAgentIdx(isEditing ? null : idx)}
                            title={isEditing ? 'Done' : 'Edit'}
                          >
                            {isEditing ? (
                              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                                <path d="M13.78 4.22a.75.75 0 010 1.06l-7.25 7.25a.75.75 0 01-1.06 0L2.22 9.28a.75.75 0 011.06-1.06L6 10.94l6.72-6.72a.75.75 0 011.06 0z" />
                              </svg>
                            ) : (
                              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                                <path d="M11.5 1.5l3 3-9 9H2.5v-3l9-9zm-1 4l-7 7v1h1l7-7-1-1z" />
                              </svg>
                            )}
                          </button>
                          {!isBuiltin && (
                            <button
                              className="agent-action-btn agent-action-delete"
                              onClick={() => setAgents(agents.filter((_, i) => i !== idx))}
                              title="Remove"
                            >
                              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                                <path d="M5.5 1h5l.5.5V3h3.5v1H13l-.7 10.2a1 1 0 01-1 .8H4.7a1 1 0 01-1-.8L3 4h-.5V3H6V1.5l.5-.5zM6 3h4V2H6v1z" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </div>
                      {isEditing && (
                        <div className="agent-card-edit">
                          <label className="field">
                            <span className="field-label">Command</span>
                            <input
                              type="text"
                              value={agent.command}
                              onChange={(e) => {
                                const updated = [...agents];
                                updated[idx] = { ...agent, command: e.target.value };
                                setAgents(updated);
                              }}
                              placeholder="e.g. claude"
                              style={{ fontFamily: 'monospace' }}
                            />
                          </label>
                          <label className="field">
                            <span className="field-label">Arguments</span>
                            <input
                              type="text"
                              value={agent.args.join(' ')}
                              onChange={(e) => {
                                const updated = [...agents];
                                updated[idx] = {
                                  ...agent,
                                  args: e.target.value.trim() ? e.target.value.trim().split(/\s+/) : [],
                                };
                                setAgents(updated);
                              }}
                              placeholder="e.g. --continue"
                              style={{ fontFamily: 'monospace' }}
                            />
                          </label>
                          <label className="field">
                            <span className="field-label">Permission-mode args (parallel agents only)</span>
                            <input
                              type="text"
                              value={(agent.permissionModeArgs ?? []).join(' ')}
                              onChange={(e) => {
                                const updated = [...agents];
                                updated[idx] = {
                                  ...agent,
                                  permissionModeArgs: e.target.value.trim()
                                    ? e.target.value.trim().split(/\s+/)
                                    : [],
                                };
                                setAgents(updated);
                              }}
                              placeholder="e.g. --permission-mode acceptEdits"
                              style={{ fontFamily: 'monospace' }}
                            />
                            <span className="field-hint">
                              Appended only when this agent is launched by a Kanban-dispatched
                              parallel worktree, so the agent can act without per-edit prompts.
                            </span>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <button
                className="batch-generate-btn"
                onClick={() => {
                  const id = `agent-${Date.now().toString(36)}`;
                  setAgents([...agents, { id, name: '', command: '', args: [] }]);
                  setEditingAgentIdx(agents.length);
                }}
              >
                + Add Agent
              </button>
            </>
          )}

          {tab === 'icons' && (
            <>
              <div className="field">
                <span className="field-label">Provider</span>
                <div className="field-row">
                  <button
                    className={`provider-btn ${iconProvider === 'gemini' ? 'provider-btn-active' : ''}`}
                    onClick={() => setIconProvider('gemini')}
                  >
                    Gemini
                  </button>
                  <button
                    className={`provider-btn ${iconProvider === 'openai' ? 'provider-btn-active' : ''}`}
                    onClick={() => setIconProvider('openai')}
                  >
                    ChatGPT
                  </button>
                </div>
              </div>

              <IconModelSelect
                key={iconProvider}
                provider={iconProvider}
                apiKey={iconProvider === 'openai' ? openaiApiKey : geminiApiKey}
                value={iconProvider === 'openai' ? openaiModel : geminiModel}
                onChange={iconProvider === 'openai' ? setOpenaiModel : setGeminiModel}
              />

              {!geminiApiKey && !openaiApiKey && (
                <span className="field-hint" style={{ color: 'var(--c-yellow)' }}>
                  No API key configured. Add one in the Integrations tab.
                </span>
              )}

              <label className="field">
                <span className="field-label">Prompt</span>
                <textarea
                  className="field-textarea"
                  value={iconPromptPrefix}
                  onChange={(e) => setIconPromptPrefix(e.target.value)}
                  placeholder="Describe the visual universe/style for generated icons..."
                  rows={3}
                />
                <span className="field-hint">
                  "Make a project icon for [name] that matches: [this text]"
                </span>
              </label>

              <label className="field">
                <span className="field-label">Style Reference Image</span>
                <div className="field-with-btn">
                  <input
                    type="text"
                    value={iconReferenceImage}
                    onChange={(e) => setIconReferenceImage(e.target.value)}
                    placeholder="(optional) /path/to/reference-icon.png"
                  />
                  <button
                    className="browse-btn"
                    onClick={async () => {
                      const file = await window.api.selectFile();
                      if (file) setIconReferenceImage(file);
                    }}
                  >
                    Browse
                  </button>
                  {iconReferenceImage && (
                    <button
                      className="browse-btn"
                      onClick={() => setIconReferenceImage('')}
                      title="Clear"
                    >
                      Clear
                    </button>
                  )}
                </div>
                {iconReferenceImage && (
                  <div className="icon-preview" style={{ marginTop: 8 }}>
                    <img
                      src={`local-file://${iconReferenceImage}`}
                      alt="Reference"
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  </div>
                )}
                <span className="field-hint">
                  All icons will use this as a visual style reference
                </span>
              </label>

              <div className="field">
                <button
                  className={`batch-generate-btn ${batchGenerating ? 'batch-generating' : ''}`}
                  onClick={onBatchGenerate}
                  disabled={batchGenerating || profilesWithoutIcons === 0}
                >
                  {batchGenerating ? (
                    <>
                      <svg className="batch-spinner" viewBox="0 0 24 24" width="16" height="16">
                        <circle
                          cx="12" cy="12" r="10"
                          fill="none" stroke="currentColor"
                          strokeWidth="3" strokeDasharray="50 20"
                        />
                      </svg>
                      Generating... {batchProgress}
                    </>
                  ) : profilesWithoutIcons === 0 ? (
                    'All profiles have icons'
                  ) : (
                    `Generate icons for ${profilesWithoutIcons} profile${profilesWithoutIcons > 1 ? 's' : ''}`
                  )}
                </button>
                <span className="field-hint">
                  Generates icons for all profiles that don't have one yet
                </span>
              </div>
            </>
          )}

          {tab === 'apps' && (
            <>
              <span className="field-hint" style={{ marginBottom: 8 }}>
                Define external applications that appear in the command bar.
                Use <code>{'{path}'}</code> in the command as a placeholder for the project directory.
              </span>

              {externalApps.map((app, idx) => (
                <div key={app.id} className="ext-app-row">
                  <div className="ext-app-icon-picker">
                    <button
                      className="ext-app-icon-btn"
                      onClick={() => {
                        // Cycle to next icon
                        const keys = Object.keys(APP_ICONS);
                        const curIdx = keys.indexOf(app.icon);
                        const nextIdx = (curIdx + 1) % keys.length;
                        const updated = [...externalApps];
                        updated[idx] = { ...app, icon: keys[nextIdx] };
                        setExternalApps(updated);
                      }}
                      title={`Icon: ${APP_ICON_LABELS[app.icon] || app.icon} (click to change)`}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        dangerouslySetInnerHTML={{ __html: APP_ICONS[app.icon] || APP_ICONS['file'] }}
                      />
                    </button>
                    <select
                      className="ext-app-icon-select"
                      value={app.icon || 'file'}
                      onChange={(e) => {
                        const updated = [...externalApps];
                        updated[idx] = { ...app, icon: e.target.value };
                        setExternalApps(updated);
                      }}
                    >
                      {Object.entries(APP_ICON_LABELS).map(([key, label]) => (
                        <option key={key} value={key}>{label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="ext-app-fields">
                    <input
                      type="text"
                      value={app.name}
                      onChange={(e) => {
                        const updated = [...externalApps];
                        updated[idx] = { ...app, name: e.target.value };
                        setExternalApps(updated);
                      }}
                      placeholder="Name"
                      className="ext-app-name"
                    />
                    <input
                      type="text"
                      value={app.command}
                      onChange={(e) => {
                        const updated = [...externalApps];
                        updated[idx] = { ...app, command: e.target.value };
                        setExternalApps(updated);
                      }}
                      placeholder='Command e.g. open -a "App" "{path}"'
                      className="ext-app-command"
                    />
                  </div>
                  <button
                    className="ext-app-delete"
                    onClick={() => {
                      setExternalApps(externalApps.filter((_, i) => i !== idx));
                    }}
                    title="Remove"
                  >
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="currentColor">
                      <path d="M1.7 0.3a1 1 0 00-1.4 1.4L5.6 7l-5.3 5.3a1 1 0 101.4 1.4L7 8.4l5.3 5.3a1 1 0 001.4-1.4L8.4 7l5.3-5.3a1 1 0 00-1.4-1.4L7 5.6 1.7 0.3z" />
                    </svg>
                  </button>
                </div>
              ))}

              <button
                className="batch-generate-btn"
                onClick={() => {
                  setExternalApps([
                    ...externalApps,
                    {
                      id: `app-${Date.now().toString(36)}`,
                      name: '',
                      icon: 'file',
                      command: '',
                    },
                  ]);
                }}
              >
                + Add Application
              </button>
            </>
          )}

          {tab === 'integrations' && (
            <>
              <div className="integration-section">
                <div className="integration-header">
                  <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" style={{ opacity: 0.7 }}>
                    <path d="M8 1a2 2 0 00-2 2v2a2 2 0 104 0V3a2 2 0 00-2-2zM3 6a2 2 0 00-2 2v1a2 2 0 104 0V8a2 2 0 00-2-2zm10 0a2 2 0 00-2 2v1a2 2 0 104 0V8a2 2 0 00-2-2zM5 11a2 2 0 012-2h2a2 2 0 110 4H7a2 2 0 01-2-2z" />
                  </svg>
                  <span className="integration-title">API Keys</span>
                </div>
                <span className="field-hint" style={{ marginBottom: 8 }}>
                  Used for icon generation and other AI features.
                </span>

                <label className="field">
                  <span className="field-label">OpenAI API Key</span>
                  <input
                    type="text"
                    value={openaiApiKey}
                    onChange={(e) => setOpenaiApiKey(e.target.value)}
                    placeholder="sk-..."
                    style={{ fontFamily: 'monospace' }}
                  />
                  <span className="field-hint">
                    Used for: icon generation (GPT Image). Get one at platform.openai.com
                  </span>
                </label>

                <label className="field">
                  <span className="field-label">Gemini API Key</span>
                  <input
                    type="text"
                    value={geminiApiKey}
                    onChange={(e) => setGeminiApiKey(e.target.value)}
                    placeholder="AIza..."
                    style={{ fontFamily: 'monospace' }}
                  />
                  <span className="field-hint">
                    Used for: icon generation (Nano Banana). Get one at ai.google.dev
                  </span>
                </label>
              </div>
            </>
          )}

          {tab === 'ordna' && (
            <>
              <span className="field-hint" style={{ marginBottom: 12 }}>
                Ordna is a git-native Kanban board. The Kanban tab opens it scoped to the active profile&apos;s working directory.
                Tasks dispatched from Ordna (TUI: <code>g</code> key, web: agent button) are injected into the active agent.
              </span>

              <div className="field">
                <span className="field-label">Mode</span>
                <div className="field-row">
                  <button
                    className={`provider-btn ${ordnaMode === 'web' ? 'provider-btn-active' : ''}`}
                    onClick={() => setOrdnaMode('web')}
                  >
                    Web
                  </button>
                  <button
                    className={`provider-btn ${ordnaMode === 'tui' ? 'provider-btn-active' : ''}`}
                    onClick={() => setOrdnaMode('tui')}
                  >
                    TUI
                  </button>
                </div>
                <span className="field-hint">
                  Web embeds the Ordna SPA in an iframe. TUI runs <code>npx -y @frehilm/ordna-cli</code> in an embedded terminal.
                </span>
              </div>

              <label className="field">
                <span className="field-label">Hook Receiver Port</span>
                <div className="field-row">
                  <input
                    type="number"
                    min="1024"
                    max="65535"
                    value={ordnaHookPort}
                    onChange={(e) => setOrdnaHookPort(Number(e.target.value) || 9876)}
                    style={{ width: 100 }}
                  />
                  <span className="field-hint">
                    Restart required. Falls back to next free port if taken.
                  </span>
                </div>
              </label>

              {ordnaHookInfo && ordnaHookInfo.url && (
                <div className="field">
                  <span className="field-label">Active Hook URL</span>
                  <input
                    type="text"
                    value={ordnaHookInfo.url}
                    readOnly
                    style={{ fontFamily: 'monospace' }}
                  />
                  <span className="field-hint">
                    Set automatically via env vars when Ordna is launched from the Kanban tab.
                  </span>
                </div>
              )}

              <label className="field field-row-toggle" style={{ marginTop: 12 }}>
                <span className="field-label">Auto-submit dispatched Kanban tasks</span>
                <label className="integration-toggle">
                  <input
                    type="checkbox"
                    checked={parallelAgentAutoRun}
                    onChange={(e) => setParallelAgentAutoRun(e.target.checked)}
                  />
                  <span className="toggle-slider" />
                </label>
              </label>
              <span className="field-hint">
                The task is always pasted into the spawned agent&apos;s prompt as
                soon as it&apos;s ready. When this is on, Enter is also pressed
                automatically to submit. Off = the task is pasted but stays in
                the prompt; click ▶ (or press Enter in the terminal) to run it.
              </span>

            </>
          )}

          {BACKUP_TAB_ENABLED && tab === 'backup' && (
            <BackupTab />
          )}
        </div>

        <div className="modal-footer">
          <div className="modal-footer-right">
            <button className="cancel-btn" onClick={onClose}>
              Cancel
            </button>
            <button className="save-btn" onClick={handleSave}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
