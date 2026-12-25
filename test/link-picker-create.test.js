// answer is that same task. Broken on purpose, the key was missed by every test. The real openLinkPicker on a stand-in page.
// Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createCommentKeys, refusalText } from '../public/js/unsaved.js';

const src = readFileSync(new URL('../public/js/drawer.js', import.meta.url), 'utf8');
const take = (head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is gone from drawer.js`);
  return src.slice(at, src.indexOf('\n}\n', at) + 2);
};
const settle = () => new Promise((r) => { setImmediate(r); });

function page() {
  const el = () => ({ value: '', innerHTML: '', textContent: '', dataset: {}, onclick: null, on: {},
    classList: { add() {}, remove() {}, toggle() {} }, addEventListener(name, fn) { this.on[name] = fn; }, focus() {}, scrollIntoView() {},
    querySelectorAll: () => [], querySelector: () => null });
  const p = { sent: [], linked: [], fail: null };
  const box = {
    state: { tasks: [{ key: 'VV-1', project: 'vv', title: 'parent' }], drawerKey: null, slug: 'vv' }, ALL: '*', drawerTask: null,
    seg: String, esc: String, tr: (s) => s, setTimeout: (fn) => fn(), linkKeys: createCommentKeys(), refusalText,
    renderDrawerLinks() {}, refresh: async () => {}, openDrawer() {}, sayRefused() {}, overlayLayer: () => () => {},
    api: async (method, path, body) => {
      if (path !== '/api/tasks') { p.linked.push(body.key); return []; }
      p.sent.push(body);
      if (p.fail) throw p.fail;
      return { key: 'VV-2' };
    },
    document: { body: { appendChild() {} }, createElement: () => {
      const parts = { '#lp-input': el(), '#lp-results': el(), '#lp-err': el() };
      const create = el();
      parts['#lp-results'].querySelector = () => create;
      p.input = parts['#lp-input'];
      p.create = create;
      return { ...el(), isConnected: true, querySelector: (s) => parts[s] };
    } },
  };
  vm.runInNewContext(`let linkPicker = null;\n${take('function linkRefused(')}\n${take('function openLinkPicker(')}\nthis.open = openLinkPicker;`, box);
  p.press = async (title) => { p.input.value = title; p.input.on.input(); p.create.onclick(); await settle(); await settle(); };
  p.open = () => box.open('child', 'VV-1');
  return p;
}

test('a task of the link picker sent again after a lost answer is the same task; other words, or after an answer, another', async () => {
  const p = page();
  p.open();
  p.fail = Object.assign(new Error('Failed to fetch'), { offline: true });
  await p.press('a part');
  await p.press('another part');
  p.open(); // closed and opened again meanwhile
  p.fail = null;
  await p.press('a part');
  assert.deepEqual(p.linked, ['VV-2'], 'the task made was not linked');
  p.open();
  await p.press('a part');
  const keys = p.sent.map((b) => b.client_key);
  assert.equal(keys.length, 4);
  assert.ok(keys[0], 'the task is sent without a key');
  assert.equal(keys[2], keys[0], 'the repeat went as a new task');
  assert.notEqual(keys[1], keys[0]);
  assert.notEqual(keys[3], keys[0], 'the same words after an answer are a new task');
});
