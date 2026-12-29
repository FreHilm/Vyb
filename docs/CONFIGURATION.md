# Configuration

Almost everything in Vyb is configured through the UI — this page is a reference for what those settings mean and where they're stored. You rarely need to edit anything by hand.

## Profiles

A profile is one agent session: a name, a working directory, and the command to run. Create and edit profiles in the in-app profile editor; they're persisted to `profiles.json` (see [Data locations](#data-locations)).

A profile looks like this on disk:

```json
{
  "id": "claude-default",
  "name": "Claude Code",
  "icon": "",
  "workingDirectory": "~/projects/my-app",
  "command": "claude",
  "args": ["--continue"],
  "statusPatterns": {
    "ready": ["for\\s*shortcuts", "\\$\\s*$"],
    "needsInput": ["\\(y\\/n\\)", "Allow\\s*once", "Yes.*No.*Always"]
  }
}
```

| Field | Description |
|-------|-------------|
| `id` | Unique identifier (auto-generated). |
| `name` | Display name in the sidebar. |
| `icon` | Path to a custom image, or empty for a generated avatar. |
| `workingDirectory` | Where the terminal starts. `~` is expanded automatically. |
| `command` | The command to run (`claude`, `codex`, `bash`, anything). |
| `args` | Command-line arguments. |
| `statusPatterns.ready` | Regexes that mark the agent as idle/ready. |
| `statusPatterns.needsInput` | Regexes that mark the agent as waiting for you. |

Built-in agents (Claude, Codex, Gemini, OpenCode) ship with sensible status patterns, so for those you usually only set a name and a directory.

### Creating a profile from Active profiles

**+** also works in the *Active profiles* view. That view isn't a workspace of its own, so the dialog asks which workspace the new profile belongs to.

### Workspace projects directory

A workspace can optionally point at a projects directory (workspace dropdown → pencil icon → *Projects directory*). When set, new profiles in that workspace get a suggested working directory inside it — named after the git repo when you paste a repo URL, otherwise after the profile name. It's only a prefill: edit it, or use **Browse** / **Temp** as usual. The editor tells you whether the folder already exists. If it doesn't, it is created when you save the profile (and a repo URL is cloned into it when the agent first starts); an existing folder is used as it is.

### Telegram (remote) profiles

Picking **Telegram** as the agent binds the profile to a remote agent's Telegram bot (for example a Hermes gateway) instead of a local command. No process is started — the agent pane becomes a chat view. Two profile fields apply:

| Field | Description |
|-------|-------------|
| Bot username | The bot your gateway registered with BotFather — the same chat you message from your phone. |
| Bot token (optional) | The bot's own API token. Only needed so Vyb can create new chat topics (only the bot can open DM threads). Stored locally, never sent anywhere except Telegram. |

The first time you open the chat pane, Vyb walks you through signing into **your own Telegram account** (API ID + API hash from [my.telegram.org/apps](https://my.telegram.org/apps), phone number, login code, and your two-factor password if you have one). The session is saved so you only do this once.

## Settings

Open settings with `Cmd+,` (macOS) or `Ctrl+,` (Windows/Linux). It's organized into tabs.

### Appearance

| Setting | Description | Default |
|---------|-------------|---------|
| Base Hue | UI color hue (0–359), or 360 for grayscale | 240 |
| Darkness | How dark the background is (0–80) | 0 |
| Text Lightness | Text brightness (0 = white, 100 = black) | 12 |
| Profile Font Size | Sidebar text size (10–20px) | 13 |
| Agent Font Size | Agent terminal text size (10–24px) | 14 |
| Shell Font Size | Shell terminal text size (10–24px) | 14 |
| File Tree Font Size | File-explorer tree text size (9–20px) | 12 |
| Quick Nav Key | Modifier for keyboard shortcuts (Cmd or Alt) | Cmd |

### Flames

The animated status indicators along each profile.

| Setting | Description | Default |
|---------|-------------|---------|
| Intensity | Brightness / opacity | 50 |
| Spread | How wide the flame spikes extend | 50 |
| Length | Width of the flame zone | 50 |
| Speed | Animation pace | 50 |

### Icons

AI-generated profile icons.

| Setting | Description | Default |
|---------|-------------|---------|
| Provider | Image service (Gemini or OpenAI) | Gemini |
| Model | Specific model (Nano Banana, GPT Image, etc.) | Nano Banana 2 |
| Prompt | Style description | Flat icon style |
| Reference Image | Optional image for visual consistency | — |
| Batch Generate | Generate icons for all profiles lacking one | — |

### Functions

Feature toggles and editor/behaviour preferences.

| Setting | Description | Default |
|---------|-------------|---------|
| Kanban | Show the Kanban (Ordna) tab | On |
| Web | Show the in-app browser tab | On |
| Open links in built-in browser | Terminal links open in the Web tab; off = system browser | On |
| Separate history per terminal | Each bottom terminal keeps its own up-arrow history, starting from a copy of your shell history (zsh and bash); off = your normal shell history | Off |
| Split view by default | Open profiles in split view (agent left, editor right) the first time they're used; a profile's own split toggle is remembered and wins | Off |
| Agent notifications | Notify when an agent finishes or needs input | On |
| Use Monaco editor | Use Monaco (vs. CodeMirror) as the file editor | On |
| Diff context lines | Lines kept around each change when collapsing unchanged regions | 6 |
| Format on save | Run Prettier on save | Off |
| Sticky scroll | Pin the enclosing scope to the top of the editor | On |
| Show hidden files | Include dotfiles in the file tree | On |
| Show author avatars | Gravatars next to commits in the git graph | On |
| Hotkey hints overlay | Opt-in HUD listing hotkeys while a modifier is held | Off |
| Default page | Start URL for the web tab | — |
| Pull strategy | merge / rebase / fast-forward-only for Pull | merge |
| Push tags by default | Include tags when pushing | Off |

### Agents

The built-in agents (Claude, Codex, Gemini, OpenCode) and any custom ones. Each agent has a name, command, args, icon, and optional *permission-mode args* (injected only for parallel/Kanban-dispatched worktree runs). Built-in agents' command/args are locked, but your edits are saved as overrides. **+ Add Agent** creates a custom entry you can point a profile at.

### Ordna (Kanban)

| Setting | Description | Default |
|---------|-------------|---------|
| Mode | **Web** (iframed board) or **TUI** (terminal board) | Web |
| Hook Receiver Port | Local port Ordna posts dispatched tasks to | 9876 |

### Apps

Custom external-app launcher buttons, shown in the **Apps** dropdown on the command bar. Each has a name, an icon from the built-in set (VS Code, Terminal, Git Branch, Folder, Globe, Rocket…), and a shell command using a `{path}` placeholder that's replaced with the active profile's directory. Ships with one default: **VS Code**.

### Integrations

| Setting | Used for |
|---------|----------|
| OpenAI API Key | Icon generation (GPT Image) |
| Gemini API Key | Icon generation (Nano Banana) |
| Telegram (API ID, API hash, session) | Remote-agent chat profiles. Set up from the chat pane's login flow, not from this tab; the saved session lives in `settings.json`. |

### Backup

Export or import all configuration — profiles, settings, layout, and icons — as a single ZIP.

## Keyboard shortcuts

Hold the configured modifier (default Cmd) to reveal on-screen navigation hints.

| Shortcut | Action |
|----------|--------|
| Mod + 1–9, 0 | Activate command-bar buttons (Agent, Files, Kanban, Web, Terminal, Git, Folder — disabled tabs are skipped) |
| Mod + ↑ / ↓ | Move between profiles |
| Mod + ← / → | Cycle between the agent pane and shell terminals |
| Ctrl + Cmd + = | Add a shell terminal split |
| Ctrl + Cmd + - | Close the last shell terminal |
| Cmd + N | New project profile |
| Cmd + S / Cmd + Shift + S | Save / Save As (file editor) |
| Cmd + Alt + F | Find & Replace (file editor) |
| Shift + Alt + F | Format document |
| Cmd + Shift + E | Reveal active file in the tree |
| Cmd + , | Open Settings |

External apps are no longer numbered — they live in the **Apps** dropdown on the command bar.

## Data locations

Everything lives under your platform's app-data directory:

- **macOS** — `~/Library/Application Support/Vyb/`
- **Windows** — `%APPDATA%\Vyb\`
- **Linux** — `~/.config/Vyb/`

Inside you'll find:

- `profiles.json` — profile definitions
- `settings.json` — appearance, fonts, keys, workspaces, pane sizes, and more
- `layout.json` — sidebar folder structure and ordering
- `icons/` — generated profile icons
- `shell-history/` — per-terminal command history, if enabled (not included in backups)

> Running a development build (`npm start`) uses a separate `Vyb (Dev)` directory, seeded once from your real data, so dev and the installed app never share — or corrupt — each other's state.
