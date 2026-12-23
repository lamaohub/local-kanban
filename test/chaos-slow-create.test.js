import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../public/js/chaos.js', import.meta.url), 'utf8');
const at = src.indexOf('async function chaosCreate(');
const code = src.slice(at, src.indexOf('\n}\n', at) + 2);

function screen() {
  const els = {};
  const page = { uploads: [], answer: null };
  const noop = () => {};
  const box = {
    $: (id) => (els[id] ||= { value: '', textContent: '', disabled: false, focus() {} }), selVal: () => 'vv', tr: (s) => s, errorLine: String,
    api: () => new Promise((ok) => { page.answer = () => ok({ key: 'VV-1' }); }),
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
