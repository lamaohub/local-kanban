// keys and the .env files no deny rule keeps Claude from reading. Settings files and a home of the test's own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import Fastify from 'fastify';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'kb-perms-')));
const home = join(tmp, 'home');
const claude = join(home, '.claude');
let P, app, db;
const HOME_WAS = process.env.HOME;
before(async () => {
  mkdirSync(claude, { recursive: true });
  Object.assign(process.env, { KB_DATA_DIR: join(tmp, 'data'), KB_CLAUDE_DIR: claude, HOME: home });
  ({ db } = await import('../src/db.js'));
  P = await import('../src/permission-check.js');
  app = Fastify();
  await app.register((await import('../src/routes/health.js')).default);
  await app.ready();
});
after(async () => { await app?.close(); process.env.HOME = HOME_WAS; rmSync(tmp, { recursive: true, force: true }); });

const json = (path, o) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, JSON.stringify(o)); };

test('an allow rule is worth a look when it reaches out or cannot be taken back; an open rule covers what starts with it', () => {
  const cases = [
    ['Bash(scp *)', 'remote'], ['Bash(ssh root@10.0.0.5 *)', 'remote'], ['Bash(rsync *root@10.0.0.5:*)', 'remote'], ['Bash(ssh*)', 'remote'],
    ['Bash(git push:*)', 'push'], ['Bash(git *)', 'push'], ['Bash(npm *)', 'publish'], ['Bash(gh pr merge *)', 'github'],
    ['Bash(rm -rf build)', 'delete'], ['Bash(pkill -f node)', 'kill'], ['Bash', 'all'], ['Bash(*)', 'all'],
    ['Bash(rtk grep *)', null], ['Bash(git status)', null], ['Bash(git)', null], ['Bash(rmdir x)', null], ['Bash(npm test)', null],
    ['Edit(~/x/**)', null], ['WebFetch', null],
  ];
  for (const [rule, want] of cases) assert.equal(P.allowRisk(rule), want, rule);
  assert.ok(P.denies(['Read(~/.ssh/**)'], '.ssh'));
  assert.ok(!P.denies(['Bash(cat ~/.ssh/id_rsa)'], '.ssh'), 'a Bash rule was taken for a wall on reading');
});

test('the picture: the person\'s rules and the folders of keys, a project\'s rules and its .env; what is covered is not said', async () => {
  json(join(claude, 'settings.json'), { permissions: { allow: ['Bash(scp *)', 'Bash(rtk grep *)', 'Read(~/x/**)'], deny: ['Read(~/.aws/**)'] } });
  mkdirSync(join(home, '.ssh'));
  mkdirSync(join(home, '.aws'));
  const a = join(tmp, 'a');
  const b = join(tmp, 'b');
  json(join(a, '.claude', 'settings.local.json'), { permissions: { allow: ['Bash(git push:*)'], defaultMode: 'bypassPermissions' } });
  writeFileSync(join(a, '.env'), 'SECRET=1\n');
  writeFileSync(join(a, '.env.production'), 'SECRET=2\n');
  writeFileSync(join(a, '.env.example'), 'SECRET=\n');
  json(join(b, '.claude', 'settings.json'), { permissions: { deny: ['Read(./.env)'] } });
  writeFileSync(join(b, '.env'), 'SECRET=3\n');
  mkdirSync(join(tmp, 'c'));
  writeFileSync(join(tmp, 'c', '.claude'), '');
  const v = await P.permissionsView([{ slug: 'a', name: 'A', path: a }, { slug: 'b', name: 'B', path: b }, { slug: 'gone', name: 'Gone', path: join(tmp, 'nope') }, { slug: 'none', name: 'None', path: null }]);
  assert.deepEqual(v.user.files, [{ level: 'user', path: '~/.claude/settings.json', exists: true }], 'the person\'s file is not named by the home');
  assert.deepEqual(v.user.findings, [
    { level: 'user', rule: 'Bash(scp *)', what: 'remote' },
    { level: 'user', what: 'keys', name: '~/.ssh', suggest: 'Read(~/.ssh/**)' },
  ], 'the rules of the person: ~/.aws has its wall, ~/.gnupg is not there, rtk grep reaches nothing');
  assert.deepEqual(v.projects.map((p) => p.slug), ['a', 'b'], 'a project without a folder is in the picture');
  const [pa, pb] = v.projects;
  assert.deepEqual(pa.findings, [
    { level: 'local', rule: 'defaultMode: bypassPermissions', what: 'bypass' },
    { level: 'local', rule: 'Bash(git push:*)', what: 'push' },
    { level: 'project', what: 'env', names: ['.env', '.env.production'], suggest: ['Read(./.env)', 'Read(./.env.*)'] },
  ], 'a sample .env is taken for a secret, or a finding is missing');
  assert.deepEqual(pb.findings, [], 'the .env behind a deny rule of the project is said');
  json(join(claude, 'settings.json'), { permissions: { deny: ['Read(**/.env*)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'] } });
  const again = await P.permissionsView([{ slug: 'a', name: 'A', path: a }]);
  assert.deepEqual(again.user.findings, []);
  assert.deepEqual(again.projects[0].findings.map((f) => f.what), ['bypass', 'push'], 'a deny rule of the person does not cover the project\'s .env');
  writeFileSync(join(claude, 'settings.json'), '{ not json');
  assert.deepEqual((await P.permissionsView([])).user.files, [{ level: 'user', path: '~/.claude/settings.json', exists: true, broken: true }]);
});

test('GET /api/health/permissions answers the picture of the board\'s projects', async () => {
  json(join(claude, 'settings.json'), { permissions: { allow: ['Bash(curl *)'] }, env: { API_KEY: 'user-secret-7f3a' } });
  const dir = join(tmp, 'board');
  mkdirSync(dir, { recursive: true });
  json(join(dir, '.claude', 'settings.local.json'), { permissions: { allow: ['Bash(gh *)'] }, env: { TOKEN: 'local-secret-9c1d' } });
  writeFileSync(join(dir, '.env'), 'DB_PASSWORD=env-secret-2b8e\n');
  db.prepare("INSERT INTO projects (slug, prefix, name, path, next_task_no) VALUES ('pm', 'PM', 'Perms', ?, 1)").run(dir);
  const r = await app.inject({ method: 'GET', url: '/api/health/permissions' });
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json().user.findings.filter((f) => f.rule).map((f) => f.rule), ['Bash(curl *)']);
  assert.ok(r.json().projects.some((p) => p.slug === 'pm'));
  for (const secret of ['user-secret-7f3a', 'local-secret-9c1d', 'env-secret-2b8e']) assert.ok(!r.body.includes(secret), `the answer carries a secret: ${secret}`);
  assert.ok(r.json().projects.find((p) => p.slug === 'pm').findings.some((f) => f.rule === 'Bash(gh *)'), 'the local file of the project is not read');
  const { ownerOnly } = await import('../src/share.js');
  assert.ok(ownerOnly('GET', '/api/health/permissions'), 'a guest of the Wi-Fi door reads the owner\'s rules');
});

const pageSrc = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');
const RU = (() => {
  const core = pageSrc('core.js');
  const open = core.indexOf('const I18N_RU = ') + 'const I18N_RU = '.length;
  return new Function(`return (${core.slice(open, core.indexOf('\n};', open) + 2)})`)();
})();
const trRu = (s) => (Object.hasOwn(RU, s) ? RU[s] : `MISSING<${s}>`);

test('every finding has its words, in Russian too', async () => {
  const { permWords } = await import('../public/js/health-rules.js');
  const findings = [
    ...['remote', 'network', 'push', 'github', 'publish', 'delete', 'sudo', 'infra', 'database', 'kill', 'all'].map((what) => ({ level: 'user', rule: 'Bash(x)', what })),
    { level: 'local', rule: 'defaultMode: bypassPermissions', what: 'bypass' },
    { level: 'user', what: 'keys', name: '~/.ssh', suggest: 'Read(~/.ssh/**)' },
    { level: 'project', what: 'env', names: ['.env'], suggest: ['Read(./.env)', 'Read(./.env.*)'] },
  ];
  for (const f of findings) {
    const w = permWords(f, { tr: trRu });
    assert.doesNotMatch(JSON.stringify(w), /MISSING|undefined/, `${f.what}: ${JSON.stringify(w)}`);
  }
  assert.match(permWords(findings.at(-1), { tr: (s) => s }).fix, /Read\(\.\/\.env\), Read\(\.\/\.env\.\*\)/);
});

test('the tab draws the findings, names the person\'s file, counts the quiet projects; its words are in the dictionary', async () => {
  const rules = await import('../public/js/health-rules.js');
  let html = '';
  const box = { get innerHTML() { return html; }, set innerHTML(v) { html = v; }, querySelector: () => null };
  const view = {
    user: { files: [{ level: 'user', path: '~/.claude/settings.json', exists: true }], findings: [{ level: 'user', rule: 'Bash(scp *)', what: 'remote' }] },
    projects: [
      { slug: 'a', name: 'Alpha', files: [{ level: 'local', path: '/x/a/.claude/settings.local.json', exists: true }], findings: [{ level: 'project', what: 'env', names: ['.env'], suggest: ['Read(./.env)', 'Read(./.env.*)'] }] },
      { slug: 'b', name: 'Beta', files: [], findings: [] },
      { slug: 'c', name: 'Gamma', files: [{ level: 'project', path: '/x/c/.claude/settings.json', exists: true, broken: true }], findings: [] },
    ],
  };
  const stubs = {
    $: () => box, HEALTH: 'health', state: { slug: 'health' }, tr: trRu, esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    api: async (method, url) => { assert.equal(`${method} ${url}`, 'GET /api/health/permissions'); return view; }, permWords: rules.permWords,
  };
  const body = pageSrc('health-perms.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
  const ctx = vm.createContext({ ...stubs });
  vm.runInContext(`${body}\nthis.render = renderPerms;`, ctx);
  await ctx.render('<tabs>');
  assert.doesNotMatch(html, /MISSING/, html.match(/MISSING<[^>]*>/g)?.join(', '));
  assert.match(html, /~\/\.claude\/settings\.json/);
  assert.match(html, /Bash\(scp \*\)/);
  assert.match(html, /Alpha[\s\S]*\.env[\s\S]*Read\(\.\/\.env\)/);
  assert.doesNotMatch(html, /Beta/, 'a project with nothing to look at has a block of its own');
  assert.match(html, /Gamma[\s\S]*JSON/, 'a broken settings file of a project is not said');
  assert.match(html, new RegExp(`${RU['Projects with nothing to look at']}: 1`));
});
