import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

// the same rule the ssh routes check a host with: a name that ssh cannot take for an option
export const HOST_RE = /^[\w.@][\w.@-]*$/;
// code hosts: ssh reaches them, but no project is deployed there
const CODE_HOSTS = new Set(['github.com', 'ssh.github.com', 'gitlab.com', 'altssh.gitlab.com', 'bitbucket.org',
  'altssh.bitbucket.org', 'codeberg.org', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com', 'git.sr.ht']);
const LOCAL = new Set(['localhost', '127.0.0.1']);
const FILE_MAX = 1 << 20;
const INCLUDE_DEPTH = 4;
export const KNOWN_MAX = 60;

const readSmall = (p) => {
  try {
    const st = statSync(p);
    return st.isFile() && st.size <= FILE_MAX ? readFileSync(p, 'utf8') : null;
  } catch { return null; }
};
// the first whole line
const readTail = (p) => {
  let fd;
  try {
    const st = statSync(p);
    if (!st.isFile()) return null;
    if (st.size <= FILE_MAX) return readFileSync(p, 'utf8');
    fd = openSync(p, 'r');
    const buf = Buffer.alloc(FILE_MAX);
    const n = readSync(fd, buf, 0, FILE_MAX, st.size - FILE_MAX);
    const text = buf.toString('utf8', 0, n);
    return text.slice(text.indexOf('\n') + 1);
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
};
const usable = (h) => Boolean(h) && HOST_RE.test(h) && !CODE_HOSTS.has(h.toLowerCase()) && !LOCAL.has(h.toLowerCase());
const unquote = (s) => s.replace(/^"(.*)"$/, '$1');

// `Include` takes paths relative to ~/.ssh and globs in the last part of the path
function includeFiles(pattern, sshDir, home) {
  let p = unquote(pattern).replace(/^~(?=\/|$)/, home);
  if (!isAbsolute(p)) p = join(sshDir, p);
  const name = basename(p);
  if (!/[*?]/.test(name)) return [p];
  if (/[*?]/.test(dirname(p))) return [];
  const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  try { return readdirSync(dirname(p)).filter((n) => re.test(n)).sort().map((n) => join(dirname(p), n)); } catch { return []; }
}

/* The Host blocks of an ssh config, in the order of the file, Include files read where they stand. */
export function configHosts(sshDir, home) {
  const out = [];
  const seen = new Set();
  const walk = (file, depth) => {
    if (depth > INCLUDE_DEPTH || seen.has(file)) return;
    seen.add(file);
    const text = readSmall(file);
    if (text == null) return;
    let block = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const m = line.match(/^(\S+?)\s*(?:=\s*|\s+)(.*)$/);
      if (!m) continue;
      const key = m[1].toLowerCase();
      const value = m[2].trim();
      if (key === 'host') {
        const names = value.split(/\s+/).map(unquote);
        block = { names, hostname: null, user: null, port: null };
        out.push(block);
      } else if (key === 'match') block = null;
      else if (key === 'include') for (const pat of value.split(/\s+/)) for (const f of includeFiles(pat, sshDir, home)) walk(f, depth + 1);
      else if (block && key === 'hostname' && !block.hostname) block.hostname = unquote(value);
      else if (block && key === 'user' && !block.user) block.user = unquote(value);
      else if (block && key === 'port' && !block.port) block.port = unquote(value);
    }
  };
  walk(join(sshDir, 'config'), 0);
  return out;
}

/* Host names of known_hosts: hashed lines (`|1|…`) say nothing, `[host]:port` is kept only on port 22. */
export function knownHosts(sshDir) {
  const text = readTail(join(sshDir, 'known_hosts'));
  if (text == null) return [];
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const f = raw.trim().split(/\s+/);
    // a marked line is a revoked key or a CA for a pattern — neither is a host this Mac has connected to
    if (!f[0] || f[0].startsWith('#') || f[0].startsWith('@')) continue;
    for (let h of f[0].split(',')) {
      if (h.startsWith('|')) continue;
      const port = h.match(/^\[(.+)\]:(\d+)$/);
      if (port) { if (port[2] !== '22') continue; h = port[1]; }
      out.push(h);
    }
  }
  return out;
}

/* One list, best first: the servers of the board's projects (they are known to work), the aliases of the ssh
   config, then the hosts ssh has seen before that no alias already names. Each name once. */
export function sshHosts({ home, projects = [] }) {
  const sshDir = join(home, '.ssh');
  const list = new Map();
  const put = (host, item) => { if (usable(host) && !list.has(host)) list.set(host, { host, ...item }); };

  const used = new Map();
  for (const p of projects) {
    const h = String(p.server || '').trim();
    if (!usable(h)) continue;
    if (!used.has(h)) used.set(h, []);
    used.get(h).push(p.name || p.slug);
  }
  const blocks = configHosts(sshDir, home);
  const aliasTarget = new Map();
  const covered = new Set();
  for (const b of blocks) {
    if (b.hostname && (CODE_HOSTS.has(b.hostname.toLowerCase()) || LOCAL.has(b.hostname.toLowerCase()))) continue;
    for (const n of b.names) {
      if (/[*?!]/.test(n)) continue;
      const to = b.hostname && b.hostname !== '%h' ? b.hostname : n;
      const target = `${b.user ? `${b.user}@` : ''}${to}${b.port && b.port !== '22' ? `:${b.port}` : ''}`;
      if (!aliasTarget.has(n)) aliasTarget.set(n, target === n ? null : target);
      covered.add(to);
    }
  }
  [...used.entries()].sort((a, b) => b[1].length - a[1].length)
    .forEach(([h, names]) => put(h, { from: 'board', target: aliasTarget.get(h) || null, projects: names }));
  for (const [n, target] of aliasTarget) put(n, { from: 'config', target, projects: [] });
  let known = 0;
  for (const h of knownHosts(sshDir)) {
    if (known >= KNOWN_MAX) break;
    if (covered.has(h) || list.has(h) || !usable(h)) continue;
    put(h, { from: 'known', target: null, projects: [] });
    known++;
  }
  return [...list.values()];
}
