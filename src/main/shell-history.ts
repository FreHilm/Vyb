import * as fs from 'fs';
import * as path from 'path';

/**
 * Optional per-terminal shell history (Settings → Functions).
 *
 * The shell does all history handling itself. Vyb only starts it with a
 * small startup file that loads the user's own config and then points
 * HISTFILE at a file belonging to that terminal. Terminal input is never
 * recorded here, so text typed into a program (a password prompt, say)
 * can't end up in these files any more than in the normal shell history.
 *
 * Setting HISTFILE in the environment is not enough: macOS's /etc/zshrc
 * overwrites it unconditionally.
 */

// zsh reads $ZDOTDIR/.zshenv, then /etc/zshrc, then $ZDOTDIR/.zshrc.
// ZDOTDIR has to point at our directory for zsh to find these files, but
// the user's own files must run with (and may change) their real value.
const ZSHENV = `if [[ -n "\${VYB_USER_ZDOTDIR-}" ]]; then
  ZDOTDIR="$VYB_USER_ZDOTDIR"
else
  unset ZDOTDIR
fi
[[ -r "\${ZDOTDIR:-$HOME}/.zshenv" ]] && builtin source "\${ZDOTDIR:-$HOME}/.zshenv"
VYB_USER_ZDOTDIR="\${ZDOTDIR-}"
ZDOTDIR="$VYB_SHIM_DIR"
`;

const ZSHRC = `if [[ -n "\${VYB_USER_ZDOTDIR-}" ]]; then
  ZDOTDIR="$VYB_USER_ZDOTDIR"
else
  unset ZDOTDIR
fi
# /etc/zshrc derived this from our ZDOTDIR; restore the user's default.
[[ "\${HISTFILE-}" == "$VYB_SHIM_DIR/"* ]] && HISTFILE="\${ZDOTDIR:-$HOME}/.zsh_history"
[[ -r "\${ZDOTDIR:-$HOME}/.zshrc" ]] && builtin source "\${ZDOTDIR:-$HOME}/.zshrc"
if [[ ! -s "$VYB_HISTFILE" ]]; then
  (umask 077; command cat -- "\${HISTFILE:-\${ZDOTDIR:-$HOME}/.zsh_history}" >| "$VYB_HISTFILE") 2>/dev/null
fi
HISTFILE="$VYB_HISTFILE"
(( HISTSIZE >= 1000 )) || HISTSIZE=1000
(( SAVEHIST > 0 )) || SAVEHIST=1000
[[ -o sharehistory || -o incappendhistorytime ]] || builtin setopt incappendhistory
builtin unset VYB_USER_ZDOTDIR VYB_SHIM_DIR VYB_HISTFILE SHELL_SESSIONS_DISABLE
`;

// "history -a" in bash 3.2 (macOS) silently saves nothing while every
// history entry comes from the current session, so a terminal that starts
// with no history at all rewrites the file instead.
const BASHRC = `[ -r ~/.bashrc ] && . ~/.bashrc
if [ ! -s "$VYB_HISTFILE" ]; then
  (umask 077; command cat -- "\${HISTFILE:-$HOME/.bash_history}" >| "$VYB_HISTFILE") 2>/dev/null
fi
HISTFILE="$VYB_HISTFILE"
shopt -s histappend
if [ -s "$HISTFILE" ]; then __vyb_save='history -a'; else __vyb_save='history -w'; fi
if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
  PROMPT_COMMAND+=("$__vyb_save")
else
  PROMPT_COMMAND="\${PROMPT_COMMAND:+$PROMPT_COMMAND
}$__vyb_save"
fi
unset __vyb_save VYB_HISTFILE SHELL_SESSIONS_DISABLE
`;

// Several terminals can start at once, so never truncate a startup file
// another shell may be reading.
function writeIfChanged(file: string, content: string): void {
  try {
    if (fs.readFileSync(file, 'utf-8') === content) return;
  } catch { /* missing: write it */ }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export interface ShellHistoryLaunch {
  args: string[];
  env: Record<string, string>;
}

/**
 * How to start `shellPath` so terminal `terminalId` keeps its own history.
 * Returns null when it should start normally: unsupported shell, a
 * temporary session terminal (`shell:<profile>|<session>:<n>`), or a
 * failure preparing the files.
 */
export function prepareShellHistory(
  userDataDir: string,
  terminalId: string,
  shellPath: string,
  userZdotdir?: string,
): ShellHistoryLaunch | null {
  const kind = path.basename(shellPath);
  if (kind !== 'zsh' && kind !== 'bash') return null;
  if (terminalId.includes('|')) return null;
  try {
    const root = path.join(userDataDir, 'shell-history');
    const shimDir = path.join(root, 'startup');
    fs.mkdirSync(shimDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
    const safeId = terminalId.replace(/[^A-Za-z0-9._-]/g, '_');
    const env: Record<string, string> = {
      VYB_HISTFILE: path.join(root, `${safeId}.${kind}_history`),
      // Terminal.app's own per-session history would replace HISTFILE if
      // Vyb was launched from Terminal.app and inherited its variables.
      SHELL_SESSIONS_DISABLE: '1',
    };
    if (kind === 'bash') {
      const rc = path.join(shimDir, 'bashrc');
      writeIfChanged(rc, BASHRC);
      return { args: ['--rcfile', rc, '-i'], env };
    }
    writeIfChanged(path.join(shimDir, '.zshenv'), ZSHENV);
    writeIfChanged(path.join(shimDir, '.zshrc'), ZSHRC);
    env.ZDOTDIR = shimDir;
    env.VYB_SHIM_DIR = shimDir;
    if (userZdotdir) env.VYB_USER_ZDOTDIR = userZdotdir;
    return { args: [], env };
  } catch (err) {
    console.warn('[shell-history] using the default history:', err);
    return null;
  }
}
