/* The environment of the person, not of the board's process.

   A board under pm2 carries pm2's own variables (`pm_id`, `pm_out_log_path`, `PM2_HOME`, `NODE_APP_INSTANCE`…), its own
   `PORT` and `NODE_ENV=production`, and its settings (`KB_*`). Whatever the board starts gets all of it unless told
   otherwise — and a program that opens an app for the person hands it on to that app: Terminal.app started by the
   board's `osascript` while it was closed kept the board's environment for every window it opened afterwards, and
   `npm run dev` in one of them took PORT=3100 and sat on the board's address. So a program that opens something for the
   person (a Terminal window, the Claude app, a terminal emulator) runs with `userEnv()`: who and where the person is,
   the language, the ssh agent, proxies and certificates — what a Terminal opened from the Dock would have. Nothing of
   the board, of pm2, or of a Claude session the board was started from; the person's shell reads their own settings.

   The same list is the base of what the board's own Claude gets inside the board (`cleanEnv` in phantom.js), which also
   passes the person's own settings for Claude. */

// What a terminal of the person has: who and where they are, the language, the ssh agent, proxies, certificates.
export const USER_VARS = /^(HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|TMUX_TMPDIR|TZ|LANG|LANGUAGE|LC_\w+|TERM|COLORTERM|SSH_AUTH_SOCK|EDITOR|VISUAL|PAGER|__CF_USER_TEXT_ENCODING|COMMAND_MODE|XDG_\w+|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|(HTTP|HTTPS|NO|ALL|FTP)_PROXY|(http|https|no|all|ftp)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|SSL_CERT_DIR)$/;

/** The environment for a program that opens an app or a window for the person: only `USER_VARS` of `env`. */
export function userEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (USER_VARS.test(k)) out[k] = v;
  return out;
}
