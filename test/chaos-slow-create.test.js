import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createCommentKeys } from '../public/js/unsaved.js';

const src = readFileSync(new URL('../public/js/chaos.js', import.meta.url), 'utf8');
const at = src.indexOf('const newKeys = ');
const code = src.slice(at, src.indexOf('\n}\n', at) + 2);

function screen() {
  const els = {};
  const page = { uploads: [], sent: [], answer: null };
  const noop = () => {};
  const box = {
    createCommentKeys,
    $: (id) => (els[id] ||= { value: '', textContent: '', disabled: false, focus() {} }), selVal: () => 'vv', tr: (s) => s, errorLine: String,
    api: (method, path, body) => new Promise((ok, no) => { page.sent.push(body); page.fail = no; page.answer = () => ok({ key: 'VV-1' }); }),
    uploadAttachment: async (blob, key, opts) => { page.uploads.push([blob, key, opts]); return null; },
    URL: { revokeObjectURL: noop }, localStore: { setItem: noop }, clearTimeout: noop, setTimeout: noop,
    ...Object.fromEntries(['renderChaosPending', 'autoGrow', 'refreshChaosStatusIc', 'refreshChaosPriIc', 'refreshChaosLabelIc', 'refreshChaosNoclaudeIc', 'loadProjects', 'renderChaosRecent'].map((n) => [n, noop])),
  };
  vm.runInNewContext(`var chaosPending = []; var chaosLabel = '', chaosNoclaude = false, chaosStatus = 'todo', chaosPriority = 0, chaosLock = false, chaosHintTimer = null;\n${code}`, box);
  return { page, box, input: box.$('chaos-input') };
}

test('typed and pasted while the task is being created stays for the next one', async () => {
  const { page, box, input } = screen();
  input.value = 'first';
  box.chaosPending.push({ blob: 'one', url: '1' });
  const creating = box.chaosCreate();
  input.value = 'first\nsecond idea';
  box.uploadAttachment = async (blob, key, opts) => { page.uploads.push([blob, key, { ...opts }]); if (blob === 'one') box.chaosPending.push({ blob: 'late', url: '2' }); return null; };
  page.answer();
  await creating;
  assert.equal(input.value, 'second idea');
  assert.deepEqual(page.uploads, [['one', 'VV-1', { keep: true }]], 'a picture cut off on its way is not kept on the card');
  assert.deepEqual([...box.chaosPending].map((p) => p.blob), ['late']);
});

test('nothing typed since: the field is empty for the next task', async () => {
  const { page, box, input } = screen();
  input.value = 'first ';
  const creating = box.chaosCreate();
  page.answer();
  await creating;
  assert.equal(input.value, '');
});

test('Create again after a lost answer is the same task to the board; other words are another one', async () => {
  const { page, box, input } = screen();
  const press = async (end) => { const going = box.chaosCreate(); end(); await going; };
  input.value = 'an idea';
  await press(() => page.fail(new Error('lost')));
  await press(() => page.fail(new Error('lost')));
  input.value = 'another idea';
  await press(() => page.fail(new Error('lost')));
  input.value = 'an idea';
  await press(() => page.answer());
  input.value = 'an idea';
  await press(() => page.answer());
  const keys = page.sent.map((b) => b.client_key);
  assert.ok(keys[0]);
  assert.equal(keys[1], keys[0], 'pressed again, the same words went as a new task');
  assert.notEqual(keys[2], keys[0]);
  assert.equal(keys[3], keys[0]);
  assert.notEqual(keys[4], keys[0], 'the same words after an answer are a new task');
});
