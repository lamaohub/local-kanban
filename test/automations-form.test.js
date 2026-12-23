import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { miniDocument } from './mini-dom.js';

const code = readFileSync(new URL('../public/js/automations.js', import.meta.url), 'utf8').replace(/^import [\s\S]*?;.*$/gm, '').replace(/^export /gm, '');

function section(last) {
  const doc = miniDocument();
  const box = doc.createElement('div');
  box.setAttribute('id', 'automations');
  doc.root.appendChild(box);
  const byId = (id) => doc.root.querySelector(`#${id}`);
  const all = (s) => doc.root.querySelectorAll(s);
  const rules = [];
  const view = () => ({ on: true, extras: {}, now: Date.now(), rules: structuredClone(rules) });
  const page = { sent: [], box, byId };
  const ctx = {
    $: byId, document: { querySelectorAll: all, createElement: (t) => doc.createElement(t), get activeElement() { return doc.activeElement; } },
    AUTO: '#auto', state: { slug: '#auto', projects: ['a', 'b', 'c'].map((slug) => ({ slug, name: slug })) },
    api: async (method, path, body) => {
      if (method === 'POST') { page.sent.push(body.project); rules.push({ id: rules.length + 1, project: body.project, kind: body.kind, state: 'armed', phase: 'idle', delay_s: 180 }); ctx.applyAutomations(view()); }
      return view();
    },
    esc: String, tr: (s) => s, ic: () => '', buildSelect() {}, keepFocus: (_b, fn) => fn(), openDrawer() {}, startModel: () => '', startEffort: () => '', checkWords: () => ({}),
    getSetting: () => '', openSettingsModal() {}, renderSidebar() {}, selectProject() {}, styledAlert() {}, refusalLine: String, failWord: () => '',
    localStore: { getItem: (k) => (k === 'kb.ui.lastProject' ? last : null) }, setInterval: () => 0, clearInterval() {},
  };
  vm.runInNewContext(`${code}\nthis.applyAutomations = applyAutomations; this.addRule = addRule;`, ctx);
  ctx.applyAutomations(view());
  page.ticked = () => all('#auto-picks input').filter((b) => b.outerHTML?.includes('checked') || b.checked || b.getAttribute?.('checked') !== null).map((b) => b.value || b.getAttribute('value'));
  page.add = () => ctx.addRule(byId('auto-add'));
  return page;
}

test('the project offered is the last one opened', () => {
  assert.deepEqual(section('b').ticked(), ['b']);
  assert.deepEqual(section(null).ticked(), ['a']);
});

test('after «Add» no other project is ticked by itself: a second press adds nothing', async () => {
  const p = section('b');
  await p.add();
  assert.deepEqual(p.sent, ['b']);
  assert.deepEqual(p.ticked(), [], 'the form picked another project');
  assert.equal(p.byId('auto-add').disabled, true);
  await p.add();
  assert.deepEqual(p.sent, ['b'], 'the second press of a double click added a rule for a project nobody picked');
});
