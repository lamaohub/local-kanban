import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { bin } from './bin-path.js';
import { expandPath } from './config.js';

export const PATH_MAX = 1024;
const BUNDLES = new Set(['.app', '.appex', '.bundle', '.framework', '.kext', '.pkg', '.mpkg', '.prefpane', '.plugin', '.qlgenerator', '.saver', '.service', '.workflow', '.action', '.xpc', '.component', '.scptd']);
const isBundle = (dir) => BUNDLES.has(extname(dir).toLowerCase()) || existsSync(join(dir, 'Contents'));

/** Why `path` cannot be asked for, or null. */
export function openPathProblem(path) {
  if (typeof path !== 'string' || !path.trim() || path.length > PATH_MAX || path.includes('\0')) return `path: a path of at most ${PATH_MAX} characters`;
  return isAbsolute(path) || path.startsWith('~/') ? null : 'path: a full path — it starts with / or ~/';
}

/** What shows `path` in the file manager: {cmd, args}, or null — nothing is there. A link is followed first: one that
    leads to an app is an app. Throws 501 on a system with no file manager the board knows. */
export function openPathSpec(path, platform = process.platform) {
  let real;
  let dir;
  try { real = realpathSync(expandPath(path)); dir = statSync(real).isDirectory(); } catch { return null; }
  if (platform === 'darwin') return { cmd: bin('open'), args: dir && !isBundle(real) ? [real] : ['-R', real] };
  if (platform === 'linux') return { cmd: bin('xdg-open'), args: [dir ? real : dirname(real)] };
  throw Object.assign(new Error('the board cannot open a folder on this system'), { statusCode: 501 });
}
