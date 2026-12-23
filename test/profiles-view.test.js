// profiles.js on a small DOM (test/mini-dom.js). No test held these: the page with no answer of the board, the switch of
// publishing in what the editor sends, the editor kept with words typed in it, a refused choice shown as if it were saved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { miniDocument } from './mini-dom.js';
import * as rules from '../public/js/profiles-rules.js';

const code = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
const LEAN = () => ({ id: 1, name: 'Lean', model: '', effort: '', env: [], mcp: ['pw'], plugins_off: [], artifacts: false });

/** The section on a board that holds `board`; `board.fail(method, path)` true — that request is refused. */
async function section(board) {
  const doc = miniDocument();
  const box = doc.createElement('div');
  box.setAttribute('id', 'profiles');
  doc.root.appendChild(box);
  doc.getElementById = (id) => doc.root.querySelector(`#${id}`);
  const page = { doc, box, sent: [], alerts: [] };
  const ctx = {
    document: doc, Date, setTimeout: () => 0, $: (id) => doc.getElementById(id), PROFILES: '__profiles', state: { slug: '__profiles', projects: board.projects },
    api: async (method, path, body) => {
      if (method !== 'GET') page.sent.push([method, path, body]);
      if (path === '/api/profiles' && method === 'GET') board.onList?.();
      if (method !== 'GET' && board.wait) await board.wait();
      if (board.fail?.(method, path)) throw Object.assign(new Error('refused'), { status: 409 });
      if (path === '/api/profiles' && method === 'GET') return structuredClone({ profiles: board.profiles, default: board.default, servers: ['pw'], plugins: [] });
      if (path === '/api/profiles/tune') return { task: null };
      if (method === 'PATCH' && path === '/api/profiles/1') { Object.assign(board.profiles[0], body, { env: Object.keys(body.env || {}) }); return structuredClone(board.profiles[0]); }
      if (path === '/api/profiles/default') board.default = body.profile;
      return {};
    },
    buildSelect: (host, o) => { host.picked = o.value; host.pick = async (v) => { host.picked = v; await o.onChange(v); }; },
    esc: (s) => String(s), seg: (s) => s, tr: (s) => s, refusalLine: (head) => `${head}: refused`, styledAlert: (s) => page.alerts.push(s),
    styledConfirm: async () => false, openDrawer() {}, selectProject() {}, launchInClaude() {}, taskPromptText: String, STATUS_LABELS: {},
    localStore: { getItem: () => null, setItem() {} }, EFFORTS: [], EFFORT_LABELS: {}, MODELS: [], ...rules,
  };
  vm.runInNewContext(`${code('profiles.js')}\n${code('profiles-view.js')}\nthis.draw = renderProfilesView;`, ctx);
  page.draw = async (opening) => { await ctx.draw(opening); await new Promise((r) => { setImmediate(r); }); };
  await page.draw(true);
  page.q = (s) => box.querySelector(s);
  return page;
}
const board = (more = {}) => ({ profiles: [LEAN(), { ...LEAN(), id: 2, name: 'Full', mcp: null, artifacts: true }], default: 1, projects: [{ slug: 'a', name: 'A', path: '/a', profile_id: null }], ...more });

test('the board does not answer: said, instead of «no profiles — everything»; read again, the section comes', async () => {
  const b = board({ fail: (m, path) => path === '/api/profiles' });
  const p = await section(b);
  assert.ok(p.q('.pv-fail'), 'a failure is drawn as a board without profiles');
  assert.equal(p.q('.pv-top'), null);
  b.fail = null;
  await p.draw(false);
  assert.ok(p.q('.pv-top'));
  assert.equal(p.box.querySelectorAll('.pf-row').length, 2);
});

test('the editor sends the switch of page publishing', async () => {
  const p = await section(board());
  const row = p.q('.pf-row');
  row.querySelector('.pf-name').value = 'Lean';
  row.querySelector('.pf-art').checked = false;
  await row.querySelector('.pf-save').onclick();
  assert.equal(p.sent[0][2].artifacts, false);
  row.querySelector('.pf-art').checked = true;
  await row.querySelector('.pf-save').onclick();
  assert.equal(p.sent[1][2].artifacts, true, 'the ticked box did not reach the board');
});

test('words typed in the editor live through another section and back; with none it is drawn anew', async () => {
  const p = await section(board());
  let row = p.q('.pf-row');
  row.querySelector('.pf-mcp').value = 'typed, not saved';
  await p.draw(true);
  assert.equal(p.q('.pf-row'), row, 'coming back to the section threw the typed words away');
  row.querySelector('.pf-mcp').value = '';
  await p.draw(true);
  assert.notEqual(p.q('.pf-row'), row);
});

test('a profile saved here and put back from elsewhere to the very list the editor was drawn from is shown as the board has it', async () => {
  const b = board();
  const p = await section(b);
  const row = p.q('.pf-row');
  row.querySelector('.pf-name').value = 'Renamed';
  row.querySelector('.pf-save').focus();
  await row.querySelector('.pf-save').onclick();
  await p.draw(false); // the event of the save: the focus is on «Save», nothing is drawn over «Saved»
  assert.equal(p.q('.pf-row'), row);
  b.profiles = board().profiles; // another tab puts the old one back
  await p.draw(false);
  p.doc.activeElement = null;
  await p.draw(false);
  assert.notEqual(p.q('.pf-row'), row, 'the editor went on showing what the board no longer has');
});

test('a choice the board refused goes back to what is saved; «Saved» outlives the event of the save', async () => {
  const b = board({ fail: (m) => m === 'PATCH' || m === 'PUT' });
  const p = await section(b);
  await p.q('.pv-psel').pick('2');
  assert.deepEqual(p.alerts, ['Not saved: refused']);
  await p.draw(false);
  assert.equal(p.q('.pv-psel').picked, '', 'the project\'s list shows a profile it does not have');
  await p.q('.pv-default').pick('2');
  assert.equal(p.q('.pv-said').textContent, 'Not saved: refused');
  await new Promise((r) => { setImmediate(r); });
  assert.equal(p.q('.pv-default').picked, '1');
  b.fail = null;
  await p.q('.pv-default').pick('2');
  await p.draw(false); // the event of this very save
  assert.equal(p.q('.pv-default').picked, '2');
  assert.equal(p.q('.pv-said').textContent, 'Saved ✓', 'the word of the save went the moment it came');
});

test('typed while a save goes: the words stay, the row is not called saved; a second press sends nothing', async () => {
  const b = board();
  let go;
  b.wait = () => new Promise((ok) => { go = ok; });
  const p = await section(b);
  const row = p.q('.pf-row');
  row.querySelector('.pf-env').value = 'A=1';
  const save = row.querySelector('.pf-save');
  const first = save.onclick();
  row.querySelector('.pf-env').value = 'A=1\nB=2';
  row.querySelector('.pf-model').value = 'opus';
  assert.ok(!save.disabled, 'Chrome takes the focus off a disabled button: the editor is drawn anew and «Saved ✓» is gone');
  await save.onclick();
  assert.equal(p.sent.length, 1, 'a double click on «Save» of a new profile made two of them');
  go();
  await first;
  assert.equal(row.querySelector('.pf-env').value, 'A=1\nB=2', 'the variables typed meanwhile are gone');
  assert.equal(row.querySelector('.pf-said').textContent, 'saved without what you typed since — save again');
  p.doc.activeElement = null;
  await p.draw(false);
  assert.equal(p.q('.pf-row'), row, 'the row counts as saved and was drawn over');
  b.wait = null;
  await save.onclick();
  assert.equal(p.sent[1][2].model, 'opus');
  assert.equal(row.querySelector('.pf-said').textContent, 'Saved ✓');
});

test('typed while the changed list is on its way to the editor: it is not drawn over the words', async () => {
  const b = board();
  const p = await section(b);
  const row = p.q('.pf-row');
  b.profiles[1].name = 'Renamed elsewhere';
  b.onList = () => { b.onList = () => { row.querySelector('.pf-mcp').value = 'typed'; }; }; // the second read is the editor's own
  await p.draw(false);
  assert.equal(p.q('.pf-row'), row);
  assert.equal(row.querySelector('.pf-mcp').value, 'typed');
});
