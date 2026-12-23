import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { changedFields, errorLine, refusalLine } from '../public/js/unsaved.js';

const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');
const take = (src, head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is gone`);
  return src.slice(at, src.indexOf('\n}\n', at) + 2).replace(/^export /, '');
};
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => { setImmediate(r); }); };
const AGAIN = 'saved without what you typed since — save again';
/** A request the test answers itself. */
function slow() {
  const calls = [];
  const send = (...args) => new Promise((ok, fail) => { calls.push({ args, ok, fail }); });
  return { calls, send };
}
const field = (value = '') => ({ value, textContent: '', disabled: false, classList: { toggle() {}, add() {}, remove() {}, contains: () => false }, dataset: {} });

function projectPage() {
  const form = { name: 'demo', description: 'old', domain: null };
  const server = slow();
  const box = {
    tr: (s) => s, seg: (s) => s, refusalLine, changedFields, form, said: [], drawn: 0,
    state: { projSettings: 'demo', projects: [{ slug: 'demo', name: 'demo', description: 'old', domain: null }] },
    $: () => ({ dataset: { slug: 'demo' } }),
    currentProject: () => box.state.projects[0], readProjectForm: () => ({ ...form }), psSnap: { ...form },
    api: server.send, refresh: async () => {}, renderSidebar() {}, renderTopbar() {}, flashSaved: (m) => box.said.push(m),
    renderProjectSettings: async () => { box.drawn += 1; const { name, description, domain } = box.state.projects[0]; Object.assign(form, { name, description, domain }); },
  };
  vm.runInNewContext(take(read('project.js'), 'async function saveProjectSettings('), box);
  return { box, form, server };
}

test('Project settings: what is typed while the save goes stays in the form, and is not called saved', async () => {
  const { box, form, server } = projectPage();
  form.description = 'new';
  const saving = box.saveProjectSettings();
  await settle();
  form.description = 'new and more';
  form.domain = 'example.com';
  server.calls[0].ok({});
  assert.equal(await saving, false, 'leaving the page would drop the words');
  assert.deepEqual([form.description, form.domain], ['new and more', 'example.com']);
  assert.deepEqual(box.said, [AGAIN]);
  assert.deepEqual(changedFields(form, box.psSnap), { description: 'new and more', domain: 'example.com' });
});

test('Project settings: a save whose list could not be read again does not give the form its old values back', async () => {
  const { box, form, server } = projectPage(); // refresh leaves state.projects as they were — the read of the list failed
  form.description = 'new';
  const saving = box.saveProjectSettings();
  await settle();
  server.calls[0].ok({});
  assert.equal(await saving, true);
  assert.equal(form.description, 'new', '«saved ✓» over the text from before the save');
  assert.deepEqual(box.said, ['saved ✓']);
});

test('the actions of a project the board refused are said, not an error of the page', () => {
  const said = /catch \((e|err)\) \{[^\n]*(flashSaved|styledAlert)\(refusalLine\(/;
  assert.match(take(read('project.js'), 'async function archiveProject('), said);
  for (const head of ['async function togglePin(', 'async function archiveMissing(']) assert.match(take(read('sidebar.js'), head), said, head);
  assert.match(read('sidebar.js'), /'\/api\/projects\/reorder', \{ slugs \}\); \} catch \(err\) \{ renderSidebar\(\); styledAlert\(/, 'a refused order stays on the screen');
});

test('the editor of a file: words typed while the save goes are not written, and it says so', async () => {
  const server = slow();
  const els = { 'fv-text': field(), 'fv-save': field(), 'fv-note': field() };
  const overlay = { isConnected: true, querySelector: () => ({}) };
  const box = {
    $: (id) => els[id] || null, tr: (s) => s, esc: (s) => s, refusalLine, styledConfirm: async () => true, alerts: [], styledAlert: (m) => box.alerts.push(m),
    document: { createElement: () => overlay, body: { appendChild() {} } }, overlayLayer: (_o, opts) => { box.layer = opts; return () => {}; }, confirmDiscard: () => 'asked',
  };
  vm.runInNewContext(`let fileEditorDirty = () => false;\n${take(read('project.js'), 'export function openFileEditor(')}`, box);
  box.openFileEditor({ title: 'CLAUDE.md', path: '/p', text: 'v0', save: server.send });
  els['fv-text'].value = 'v1';
  const saving = els['fv-save'].onclick();
  await settle();
  els['fv-text'].value = 'v1 and more';
  server.calls[0].ok({ backup_name: 'b' });
  await saving;
  assert.equal(server.calls[0].args[0], 'v1');
  assert.equal(els['fv-note'].textContent, AGAIN);
  assert.equal(els['fv-save'].disabled, false, 'the rest cannot be saved');
  assert.equal(box.layer.confirmClose(), 'asked', 'the editor closes over words that are in no file');
  const last = els['fv-save'].onclick();
  await settle();
  server.calls[1].ok({});
  await last;
  assert.equal(els['fv-note'].textContent, 'saved ✓');
  assert.equal(box.layer.confirmClose(), true);
});

function skillsEditor() {
  const src = read('settings.js');
  const handler = (id) => { const at = src.indexOf(`$('${id}').onclick = async () => {`); assert.ok(at >= 0, id); return src.slice(at, src.indexOf('\n  };\n', at) + 5); };
  const server = slow();
  const els = { 'sk-text': field(), 'sk-save': field(), 'sk-fetch': field(), 'sk-note': field() };
  const box = { $: (id) => els[id], tr: (s) => s, seg: (s) => s, LANG: 'en', errorLine, api: server.send, styledConfirm: async () => true, styledAlert() {}, loadSkillText() {} };
  vm.runInNewContext(`let skillSel = { name: 'one', real_path: '/one', saved: 'v0' };\n${take(src, 'export function skillDirty(')}\n${take(src, 'function updateSkillState(')}\n${handler('sk-save')}\n${handler('sk-fetch')}
this.pick = (s) => { skillSel = s; }; this.dirty = skillDirty;`, box);
  return { box, els, server };
}

test('Skills: words typed while the save goes are still not saved', async () => {
  const { box, els, server } = skillsEditor();
  els['sk-text'].value = 'v1';
  const saving = els['sk-save'].onclick();
  await settle();
  els['sk-text'].value = 'v1 and more';
  server.calls[0].ok({});
  await saving;
  assert.ok(box.dirty(), 'the closing of Settings would not ask');
  assert.equal(els['sk-note'].textContent, AGAIN);
});

test('Skills: the shared version asked for one skill does not land in the editor of another picked since', async () => {
  const { box, els, server } = skillsEditor();
  const asking = els['sk-fetch'].onclick();
  box.pick({ name: 'two', real_path: '/two', saved: 'text of two' });
  els['sk-text'].value = 'text of two';
  server.calls[0].ok({ text: 'shared text of one', source: 'github', lang: 'en' });
  await asking;
  assert.equal(els['sk-text'].value, 'text of two', 'saved now, it would replace the other skill');
});

test('Project settings: a slow list of skills does not put back the deploy skill the person took off', async () => {
  const server = slow();
  const host = { dataset: { value: 'deploy' } };
  const built = [];
  const box = { $: (id) => (id === 'ps-skill' ? host : { dataset: { slug: 'demo' } }), api: server.send, tr: (s) => s, selVal: (h) => h.dataset.value,
    buildSelect: (h, o) => { h.dataset.value = o.value; built.push(o.value); } };
  const src = read('project.js');
  vm.runInNewContext(['export function deploySkills(', 'export function skillOptions(', 'function buildSkillSelect(', 'async function loadSkillOptions('].map((h) => take(src, h)).join('\n'), box);
  const loading = box.loadSkillOptions({ slug: 'demo', deploy_skill: 'deploy' });
  host.dataset.value = ''; // «not set — no deploy», picked while the list was on its way
  server.calls[0].ok({ items: [{ name: 'deploy' }] });
  await loading;
  assert.deepEqual(built, ['']);
});
