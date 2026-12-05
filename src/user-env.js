/* The environment of the person, not of the board's process.

   A board under pm2 carries pm2's own variables (`pm_id`, `pm_out_log_path`, `PM2_HOME`, `NODE_APP_INSTANCE`…), its own
   `PORT` and `NODE_ENV=production`, and its settings (`KB_*`). Whatever the board starts gets all of it unless told
   otherwise — and a program that opens an app for the person hands it on to that app: Terminal.app started by the
   board's `osascript` while it was closed kept the board's environment for every window it opened afterwards, and
   `npm run dev` in one of them took PORT=3100 and sat on the board's address. So a program that opens something for the
   person (a Terminal window, the Claude app, a terminal emulator) runs with `userEnv()`: who and where the person is,
   the language, the ssh agent, proxies and certificates, the PATH without what a Claude session added to it — what a
   Terminal opened from the Dock would have. Nothing of
   the board, of pm2, or of a Claude session the board was started from; the person's shell reads their own settings.

   The same list is the base of what the board's own Claude gets inside the board (`cleanEnv` in phantom.js), which also
   passes the person's own settings for Claude. */

import { existsSync, readFileSync } from 'node:fs';
import { delimiter, isAbsolute, join, normalize, sep } from 'node:path';

// What a terminal of the person has: who and where they are, the language, the ssh agent, proxies, certificates.
export const USER_VARS = /^(HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|TMUX_TMPDIR|TZ|LANG|LANGUAGE|LC_\w+|TERM|COLORTERM|SSH_AUTH_SOCK|EDITOR|VISUAL|PAGER|__CF_USER_TEXT_ENCODING|COMMAND_MODE|XDG_\w+|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|(HTTP|HTTPS|NO|ALL|FTP)_PROXY|(http|https|no|all|ftp)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/;

/* PATH is the person's variable, but the board's PATH is not quite the person's: it is the PATH of the shell pm2 was
   started or restarted from, and that is often a Claude session. Claude Code puts the `bin` of every plugin on it
   (`~/.claude/plugins/cache/<market>/<plugin>/<version>/bin`), the Claude app the `bin` of its skills
   (`~/Library/Application Support/Claude/local-agent-mode-sessions/…/bin`), the board the `bin` of its own `kb` — once
   per nesting, so the same folder comes two and three times. A login shell does not clean it: path_helper puts the
   system folders first and keeps the rest as the tail, so the window carried the session's folders for good.
   Taken off: folders inside Claude Code's plugins and the Claude app's data, a board's own `bin`, and repeats (the
   first one wins, so what a name finds stays the same). Everything else stays as it was — Homebrew, nvm, ~/.local/bin,
   whatever the person or their system added — and their shell's own settings (.zprofile, .zshrc) run in the window
   anyway, so a folder taken off here that they keep there comes back.
   Not the PATH of a login shell of the person instead: getting it means running their interactive shell (~0.7 s on the
   owner's Mac, more with a heavy .zshrc, and it can wait on the terminal) before every window, and it misses what
   their session got from outside the shell files. */
const DESKTOP_DATA = process.platform === 'darwin' ? ['Library', 'Application Support', 'Claude'] : ['.config', 'Claude'];

/** Is `dir` the `bin` of a local-kanban checkout or install (its `kb` next to the board's code)? Not a folder of
    global commands where `npm i -g` linked a `kb`: there is no board's code beside it. */
function boardBin(dir) {
  if (!existsSync(join(dir, 'kb'))) return false;
  try { return JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf8')).name === 'local-kanban'; } catch { return false; }
}

/** `path` without what a Claude session or a board added to it, and without repeats. */
export function userPath(path, env = process.env) {
  if (!path) return path;
  const home = env.HOME;
  const inside = [env.CLAUDE_CONFIG_DIR && join(env.CLAUDE_CONFIG_DIR, 'plugins'), home && join(home, '.claude', 'plugins'), home && join(home, ...DESKTOP_DATA)]
    .filter(Boolean).map((d) => d + sep);
  const seen = new Set();
  const out = [];
  for (const dir of path.split(delimiter)) {
    // `/usr/bin/` and `//usr//bin` are `/usr/bin` again: the same folder, the first spelling kept
    const key = isAbsolute(dir) ? normalize(dir).replace(/(.)\/+$/, '$1') : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isAbsolute(dir) && (inside.some((d) => `${normalize(dir)}${sep}`.startsWith(d)) || boardBin(dir))) continue;
    out.push(dir);
  }
  return out.join(delimiter);
}

/** The environment for a program that opens an app or a window for the person: only `USER_VARS` of `env`, its PATH
    without what a Claude session or a board added. */
export function userEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (USER_VARS.test(k)) out[k] = v;
  if (out.PATH) out.PATH = userPath(out.PATH, env);
  return out;
}
