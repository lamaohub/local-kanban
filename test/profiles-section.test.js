// «Set up with Claude» task goes, and the stage of the open one. The rules are a leaf the page imports (profiles-rules.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepsOf, profileUse, projectProfiles, tuneProject, tuneStage } from '../public/js/profiles-rules.js';

const lean = { id: 1, name: 'Lean', mcp: ['playwright'], plugins_off: ['figma@official'], artifacts: false, env: ['CLAUDE_CODE_DISABLE_ARTIFACT'], model: '', effort: '' };
const full = { id: 2, name: 'Full', mcp: null, plugins_off: [], artifacts: true, env: [], model: '', effort: '' };
const router = { id: 3, name: 'Router', mcp: null, plugins_off: [], artifacts: true, env: ['ANTHROPIC_BASE_URL'], model: 'x/opus', effort: 'high' };

test('a project starts with its own profile, else the board\'s; an archived one is not listed; a deleted profile is none of its own', () => {
  const projects = [
    { slug: 'a', name: 'A', path: '/a', profile_id: 2 },
    { slug: 'b', name: 'B', path: null, profile_id: null },
    { slug: 'c', name: 'C', path: '/c', profile_id: 99 },
    { slug: 'z', name: 'Z', path: '/z', archived: 1, profile_id: 1 },
  ];
  const rows = projectProfiles(projects, [lean, full], 1);
  assert.deepEqual(rows.map((r) => [r.slug, r.own, r.profile?.name, r.from]), [['a', 2, 'Full', 'own'], ['b', null, 'Lean', 'board'], ['c', null, 'Lean', 'board']]);
  assert.deepEqual(profileUse(rows), { 1: 2, 2: 1 });
  const bare = projectProfiles(projects, [lean, full], null);
  assert.deepEqual(bare.map((r) => [r.slug, r.from]), [['a', 'own'], ['b', 'none'], ['c', 'none']], 'no board profile — a project without one starts with everything');
});

test('what a profile leaves: servers (null — all), plugins off, publishing, and the rest without the switch of publishing', () => {
  assert.deepEqual(keepsOf(lean), { mcp: ['playwright'], off: ['figma@official'], artifacts: false, extra: [] });
  assert.deepEqual(keepsOf(full), { mcp: null, off: [], artifacts: true, extra: [] });
  assert.deepEqual(keepsOf(router).extra, ['x/opus', 'high', 'ANTHROPIC_BASE_URL']);
  assert.equal(keepsOf(null), null);
  assert.equal(keepsOf({ ...full, mcp: [] }).mcp.length, 0, 'an empty list is «no server», not «all»');
});

test('the task of the set-up goes to the project picked before, else the last opened, else the first with a folder', () => {
  const rows = [{ slug: 'nofolder', path: null }, { slug: 'one', path: '/1' }, { slug: 'two', path: '/2' }];
  assert.equal(tuneProject(rows, 'two', 'one'), 'two');
  assert.equal(tuneProject(rows, 'gone', 'one'), 'one');
  assert.equal(tuneProject(rows, 'nofolder', 'nofolder'), 'one', 'a project without a folder cannot start Claude');
  assert.equal(tuneProject([{ slug: 'x', path: null }], null, null), null);
  assert.deepEqual([null, 'backlog', 'todo', 'prep', 'doing', 'deploy', 'review'].map((s) => tuneStage(s && { status: s })),
    [null, 'todo', 'todo', 'working', 'working', 'working', 'review']);
});

test('the section is wired where every section is: the page, the boot lists, the views, the sidebar, the title', () => {
  const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');
  assert.match(read('index.html'), /<div id="profiles" class="now-view profiles-view hidden"><\/div>/);
  const css = read('style.css');
  assert.match(css, /html\.booting #profiles\b/);
  assert.equal((css.match(/html\.booted #profiles\b/g) || []).length, 2, 'the animation of the opening and its copy for reduced motion');
  assert.match(read('js/sse.js'), /SPECIAL_VIEWS = \[[^\]]*\bPROFILES\b/);
  assert.match(read('js/sse.js'), /\$\('profiles'\)\.classList\.toggle\('hidden', view !== 'profiles'\)/);
  const side = read('js/sidebar.js');
  for (const re of [/const openable = \[[^\]]*\bPROFILES\b/, /SECTION_VIEW = \{[^}]*\[PROFILES\]: 'profiles'/, /const special = \[[^\]]*\bPROFILES\b/, /state\.slug === PROFILES\) \{ const opening = showView\('profiles'\); await renderProfilesView\(opening\)/, /profEl\.onclick = \(\) => selectProject\(PROFILES\)/]) {
    assert.match(side, re);
  }
  assert.match(read('js/init.js'), /'boot-view', \[[^\]]*\bPROFILES\b/);
  assert.match(read('app.js'), /renderProfilesView/);
  assert.ok(!/renderProfiles\(\$\('pf-box'\)\)/.test(read('js/settings.js')), 'Settings draws a second editor of the profiles: its fields have fixed ids');
});
