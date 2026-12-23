// aliases of ~/.ssh/config (Include too), the hosts of known_hosts — and nothing it cannot use as a host.
// Run: node --test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { sshHosts, KNOWN_MAX } from '../src/ssh-hosts.js';
import { hostHint, hostMatches } from '../public/js/host-rules.js';

let home, dataDir, app, ownerOnly;
const savedHome = process.env.HOME;

const CONFIG = `# a comment
Host prod web-alias
  HostName 10.0.0.5
  User root
Host *.internal !bad
  User nobody
Host github.com
  HostName github.com
  User git
Host gh-work
  HostName ssh.github.com
Host "quoted"
  HostName=10.0.0.6
  Port 2222
Host plain
Match host something
  User matched
Include conf.d/*.conf
Include ~/.ssh/missing
`;
const INCLUDED = 'Host from-include\n  HostName 10.0.0.7\n';
const KNOWN = [
  '# comment',
  '10.0.0.5 ssh-ed25519 AAAA', // the HostName of an alias — the alias names it already
  '10.0.0.9,box.example ssh-ed25519 AAAA',
  '|1|abc=|def= ssh-ed25519 AAAA', // hashed — says nothing
  '[10.0.0.10]:2211 ssh-ed25519 AAAA', // another port — `ssh <host>` would not reach it
  '[10.0.0.11]:22 ssh-ed25519 AAAA',
  '@cert-authority *.corp ssh-rsa AAAA',
  '@revoked 10.0.0.12 ssh-rsa AAAA',
  'github.com ssh-ed25519 AAAA',
  'localhost ssh-ed25519 AAAA',
  '-oProxyCommand=x ssh-ed25519 AAAA',
  '',
].join('\n');

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'kb-ssh-home-'));
  mkdirSync(join(home, '.ssh', 'conf.d'), { recursive: true });
  writeFileSync(join(home, '.ssh', 'config'), CONFIG);
  writeFileSync(join(home, '.ssh', 'conf.d', 'a.conf'), INCLUDED);
  writeFileSync(join(home, '.ssh', 'conf.d', 'skip.txt'), 'Host not-included\n');
  writeFileSync(join(home, '.ssh', 'known_hosts'), KNOWN);
  dataDir = mkdtempSync(join(tmpdir(), 'kb-ssh-data-'));
  process.env.KB_DATA_DIR = dataDir;
  await import('../src/db.js'); // only now: share.js opens the database too, and a static import would open the real one
  ({ ownerOnly } = await import('../src/share.js'));
  const projectRoutes = (await import('../src/routes/projects.js')).default;
  app = Fastify();
  await app.register(projectRoutes);
  await app.ready();
});

after(async () => {
  await app?.close();
  process.env.HOME = savedHome;
  for (const d of [home, dataDir]) if (d) rmSync(d, { recursive: true, force: true });
});

test('the list: board servers first, then config aliases, then hosts ssh has seen — each once', () => {
  const hosts = sshHosts({ home, projects: [
    { name: 'Site', server: 'prod' }, { name: 'Bot', server: '10.0.0.20' }, { name: 'Api', server: '10.0.0.20' },
    { name: 'Odd', server: '-oProxyCommand=x' }, { name: 'Empty', server: '' },
  ] });
  const names = hosts.map((h) => h.host);
  assert.deepEqual(names, ['10.0.0.20', 'prod', 'web-alias', 'quoted', 'plain', 'from-include', '10.0.0.9', 'box.example', '10.0.0.11'],
    `the list came out as ${names.join(', ')}`);
  const by = Object.fromEntries(hosts.map((h) => [h.host, h]));
  assert.deepEqual(by['10.0.0.20'], { host: '10.0.0.20', from: 'board', target: null, projects: ['Bot', 'Api'] });
  assert.deepEqual(by.prod, { host: 'prod', from: 'board', target: 'root@10.0.0.5', projects: ['Site'] }, 'a board server that is an alias says where it leads');
  assert.equal(by.quoted.target, '10.0.0.6:2222', 'quotes, «=» and a port of the config are read');
  assert.equal(by.plain.target, null, 'an alias without a HostName leads to itself');
  assert.equal(by['10.0.0.9'].from, 'known');
});

test('nothing ssh cannot take for a host, and no code host, is offered', () => {
  const names = sshHosts({ home, projects: [] }).map((h) => h.host);
  for (const bad of ['*.internal', '!bad', 'github.com', 'gh-work', 'not-included', '10.0.0.5', '10.0.0.10', '10.0.0.12', '*.corp', 'localhost', '-oProxyCommand=x']) {
    assert.ok(!names.includes(bad), `${bad} is offered`);
  }
  assert.ok(!names.some((n) => n.startsWith('|')), 'a hashed known_hosts line is offered');
});

test('no ~/.ssh at all — an empty list, not an error', () => {
  const empty = mkdtempSync(join(tmpdir(), 'kb-ssh-empty-'));
  try { assert.deepEqual(sshHosts({ home: empty, projects: [] }), []); } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('known_hosts adds no more than KNOWN_MAX hosts', () => {
  const big = mkdtempSync(join(tmpdir(), 'kb-ssh-big-'));
  try {
    mkdirSync(join(big, '.ssh'));
    writeFileSync(join(big, '.ssh', 'known_hosts'), Array.from({ length: KNOWN_MAX + 40 }, (_, i) => `10.1.${i >> 8}.${i & 255} ssh-ed25519 AAAA`).join('\n'));
    assert.equal(sshHosts({ home: big, projects: [] }).length, KNOWN_MAX);
  } finally { rmSync(big, { recursive: true, force: true }); }
});

test('GET /api/projects/ssh-hosts reads the home of the board and the servers of its live projects', async () => {
  process.env.HOME = home;
  const mk = async (slug, server, extra = {}) => {
    const r = await app.inject({ method: 'POST', url: '/api/projects', payload: { slug, name: slug, server, server_path: '/srv/x', ...extra } });
    assert.ok(r.statusCode < 300, r.body);
  };
  await mk('alpha', '10.0.0.30');
  await mk('beta', '10.0.0.31');
  await app.inject({ method: 'PATCH', url: '/api/projects/beta', payload: { archived: 1 } });
  const r = await app.inject({ method: 'GET', url: '/api/projects/ssh-hosts' });
  assert.equal(r.statusCode, 200, r.body);
  const names = r.json().hosts.map((h) => h.host);
  assert.equal(names[0], '10.0.0.30', 'the server of a project on the board does not come first');
  assert.ok(!names.includes('10.0.0.31'), 'an archived project still offers its server');
  assert.ok(names.includes('from-include'), 'the ssh config of the board\'s home was not read');
});

test('a guest of the Wi-Fi door does not read the owner\'s ssh hosts', () => {
  assert.equal(ownerOnly('GET', '/api/projects/ssh-hosts'), true);
});

test('the picker: typing filters by host, alias target and project; a known host in the field opens nothing', () => {
  const hosts = [
    { host: 'prod', from: 'config', target: 'root@10.0.0.5', projects: [] },
    { host: '10.0.0.20', from: 'board', target: null, projects: ['Shop', 'Blog', 'Mail'] },
    { host: '10.0.0.9', from: 'known', target: null, projects: [] },
  ];
  assert.equal(hostMatches(hosts, '').length, 3);
  assert.deepEqual(hostMatches(hosts, '10.0.0.5').map((h) => h.host), ['prod'], 'an alias is not found by where it leads');
  assert.deepEqual(hostMatches(hosts, 'blog').map((h) => h.host), ['10.0.0.20'], 'a host is not found by its project');
  assert.deepEqual(hostMatches(hosts, 'PROD'), [], 'the field holding a known host still opens the list over the form');
  assert.deepEqual(hostMatches(hosts, '10.0.0.2').map((h) => h.host), ['10.0.0.20']);
  const tr = (s) => s;
  assert.equal(hostHint(hosts[0], tr), 'root@10.0.0.5');
  assert.equal(hostHint(hosts[1], tr), 'on the board: Shop, Blog +1');
  assert.equal(hostHint(hosts[2], tr), 'connected before');
  assert.equal(hostHint({ host: 'plain', from: 'config', target: null, projects: [] }, tr), 'from ~/.ssh/config');
});

test('the hint words are in the dictionary, and the picker is in both forms', () => {
  const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  for (const k of ['on the board:', 'connected before', 'from ~/.ssh/config', 'known SSH hosts', 'pick from the list or type an address']) {
    assert.ok(core.includes(`  '${k}': '`), `no translation of «${k}»`);
  }
  assert.match(readFileSync(new URL('../public/js/sidebar.js', import.meta.url), 'utf8'), /attachHostPick\(\$\('wiz-server'\)/);
  assert.match(readFileSync(new URL('../public/js/project.js', import.meta.url), 'utf8'), /attachHostPick\(\$\('ps-server'\)/);
});

test('↵ that picks a host from the list does not save the settings page', () => {
  // both handlers sit on the same field: stopPropagation did not stop the page saving every field typed but not saved
  const pick = readFileSync(new URL('../public/js/host-pick.js', import.meta.url), 'utf8');
  assert.match(pick, /e\.key === 'Enter' && isOpen\(\)[\s\S]{0,400}e\.preventDefault\(\); e\.stopImmediatePropagation\(\); pick\(/);
  const project = readFileSync(new URL('../public/js/project.js', import.meta.url), 'utf8');
  assert.match(project, /inp\.onkeydown = \(e\) => \{ if \(e\.key === 'Enter' && !e\.defaultPrevented\) saveProjectSettings\(\); \}/);
});

test('Esc in a window closes a dropdown open in it first, not the window', () => {
  // the window listens in the capture phase, before the page's own Esc: it has to look for an open dropdown itself
  const sidebar = readFileSync(new URL('../public/js/sidebar.js', import.meta.url), 'utf8');
  const onKey = sidebar.slice(sidebar.indexOf('const onKey = (e) => {'), sidebar.indexOf("document.addEventListener('keydown', onKey, true)"));
  assert.match(onKey, /overlay\.querySelector\('\.kbsel\.open'\)\) \{ closeOpenSelect\(\); return; \}\s*\n\s*requestClose\(\);/);
});

const sshHome = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-ssh-x-'));
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, '.ssh', name, '..'), { recursive: true }); writeFileSync(join(dir, '.ssh', name), text); }
  return dir;
};
test('Include in a circle and too deep ends; a leading dash alone is refused; an alias of this Mac is no server', () => {
  const deep = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`d${i}`, `Host deep-${i}\nInclude d${i + 1}\n`]));
  const dir = sshHome({ config: 'Host a\nInclude b\nInclude d0\nHost me\n  HostName localhost\nHost me2\n  HostName 127.0.0.1\nHost -dash\n', b: 'Host b\nInclude config\nInclude b\n', ...deep });
  try {
    const names = sshHosts({ home: dir, projects: [{ name: 'x', server: '-lroot' }] }).map((h) => h.host);
    assert.deepEqual(names, ['a', 'b', 'deep-0', 'deep-1', 'deep-2', 'deep-3'], 'the depth of Include, a circle, a name with a dash in front or an alias of this very Mac');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('known_hosts past the size read at once gives its last hosts, not none', () => {
  const line = (h) => `${h} ssh-ed25519 ${'A'.repeat(200)}\n`;
  const dir = sshHome({ known_hosts: line('old.example') + line('|1|abc=|def=').repeat(6000) + line('new.example') });
  try { assert.deepEqual(sshHosts({ home: dir, projects: [] }).map((h) => h.host), ['new.example']); } finally { rmSync(dir, { recursive: true, force: true }); }
});
