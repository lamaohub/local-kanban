import { join, dirname, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const packaged = ROOT.split(sep).includes('node_modules');
const defaultDataDir = () => {
  if (existsSync(join(ROOT, 'data', 'kanban.db'))) return join(ROOT, 'data');
  return packaged ? join(homedir(), '.local-kanban') : join(ROOT, 'data');
};

const env = (...names) => {
  for (const n of names) {
    const v = process.env[n];
    if (v !== undefined && v !== '') return v;
  }
  return '';
};

export function expandPath(p) {
  if (!p) return p;
  const home = p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p;
  return resolve(home);
}

export const DATA_DIR = expandPath(env('KB_DATA_DIR')) || defaultDataDir();
export const PORT = Number(env('PORT') || 3100);
/** Why `v` is no port the board can listen on, or null: a whole number 1…65535. Past that Node threw a RangeError at
    listen, and the person got a JSON log line with a stack instead of a word. */
export const portProblem = (v) => (/^\d+$/.test(String(v).trim()) && Number(v) >= 1 && Number(v) <= 65535 ? null
  : `the port must be a whole number from 1 to 65535 — got «${v}»`);

export const localRoot = () => expandPath(env('KB_LOCAL_ROOT'))
  || (env('KB_DATA_DIR') ? join(DATA_DIR, 'projects') : join(homedir(), 'claude-projects'));
// pm2's own home (its PM2_HOME, ~/.pm2 by default): its pid file says whether a daemon runs to ask
export const pm2Home = () => expandPath(env('PM2_HOME')) || join(homedir(), '.pm2');
export const panelUrl = () => env('KB_PANEL_URL', 'PANEL_URL');
export const panelInfo = () => env('KB_PANEL_INFO', 'PANEL_INFO');
export const skillsExtra = () => env('KB_SKILLS_EXTRA').split(':').filter(Boolean);
export const sseMax = () => Number(env('KB_SSE_MAX')) || 20;
export const sharePort = () => Number(env('KB_SHARE_PORT')) || PORT + 10;
// a check board opened from a backup (src/restore.js) — it opens nothing to the network
export const isPreviewBoard = () => Boolean(env('KB_PREVIEW_TTL_MS'));
export const allowedHosts = () => env('KB_ALLOWED_HOSTS').split(',').map((s) => s.trim()).filter(Boolean);
export const langOverride = () => env('KB_LANG');
export const ghOwnerEnv = () => env('KB_GH_OWNER');
export const ghRepoEnv = () => env('KB_GH_REPO');
export const ghBinEnv = () => expandPath(env('KB_GH_BIN'));
export const claudeDir = () => expandPath(env('KB_CLAUDE_DIR', 'CLAUDE_CONFIG_DIR')) || join(homedir(), '.claude');
// The folder of Claude Code's managed settings (managed-settings.json and managed-settings.d/) — where
// Claude Code itself looks on each system; the variable is for tests and unusual installs. Only read.
export const claudeManagedDir = () => expandPath(env('KB_CLAUDE_MANAGED_DIR'))
  || (process.platform === 'darwin' ? '/Library/Application Support/ClaudeCode'
    : process.platform === 'win32' ? 'C:\\Program Files\\ClaudeCode' : '/etc/claude-code');
export const claudeDirFrom = () => (env('KB_CLAUDE_DIR') ? 'KB_CLAUDE_DIR' : env('CLAUDE_CONFIG_DIR') ? 'CLAUDE_CONFIG_DIR' : 'default');
// nothing of the board makes it: neither connecting (src/claude-setup.js) nor a skill written into it (src/skills.js)
export const missingClaudeDir = () => {
  if (claudeDirFrom() !== 'KB_CLAUDE_DIR') return false;
  try { return !statSync(claudeDir()).isDirectory(); } catch { return true; }
};
export const missingClaudeDirError = () => `${claudeDir()} does not exist — check KB_CLAUDE_DIR; the board does not make it, nothing was written`;
export const launchDryRun = () => Boolean(env('KB_LAUNCH_DRYRUN'));
export const tmuxSocket = () => env('KB_TMUX_SOCKET') || 'local-kanban';
export const claudeBin = () => expandPath(env('KB_CLAUDE_BIN'));
export const voiceDir = () => expandPath(env('KB_VOICE_DIR')) || join(homedir(), '.local', 'share', 'local-kanban', 'voice');
export const claudeConfigFile = () => (env('KB_CLAUDE_DIR', 'CLAUDE_CONFIG_DIR') ? join(claudeDir(), '.claude.json') : join(homedir(), '.claude.json'));
