/* The note of a refused save says what to do, and that is to be doable where it is read. On a phone the open card lies
   over the top bar, so its old advice — «click “not saved” at the top» — pointed at a badge under the card's ⋯
   (elementFromPoint at the badge's center was #drawer-menu at 320 and 390, Chromium and WebKit). The note now carries
   its own «Send again» while the change waits in the resend queue, the badge's own resend; and as the note pushes the
   card's fields down by its height, an open label palette follows its «+ label» instead of covering the row of labels.
   The functions of public/js/drawer.js run here for real (vm) on stand-ins. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { canRetry } from '../public/js/unsaved.js';

const src = readFileSync(new URL('../public/js/drawer.js', import.meta.url), 'utf8');
const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const take = (head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is gone from drawer.js`);
  return src.slice(at, src.indexOf('\n}\n', at) + 2).replace(/^export /, '');
};

function fakeEl(rect = null) {
  const classes = new Set(['hidden']);
  return {
    textContent: '', style: {}, onclick: null, rect,
    getClientRects() { return this.rect ? [this.rect] : []; },
    getBoundingClientRect() { return this.rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    classList: {
      contains: (c) => classes.has(c),
      toggle: (c, on) => { const v = on === undefined ? !classes.has(c) : Boolean(on); if (v) classes.add(c); else classes.delete(c); return v; },
    },
  };
}

function card() {
  const els = { 'd-save-note': fakeEl(), 'd-save-text': fakeEl(), 'd-save-retry': fakeEl() };
  const calls = { retries: 0 };
  const box = {
    $: (id) => els[id] || null,
    window: { innerWidth: 390 },
    canRetry,
    retryUnsaved: async () => { calls.retries++; },
  };
  vm.runInNewContext(['var refusedNote = null;', take('function placeLabelPicker('), take('function showSaveNote(')].join('\n'), box);
  const shown = (id) => !els[id].classList.contains('hidden');
  return { box, els, calls, shown };
}

test('a change waiting in the resend queue gets «Send again» in the note itself, and it is the badge\'s resend', () => {
  const c = card();
  for (const [e, waits] of [
    [{ status: 500 }, true],
    [{ offline: true }, true],
    [{ status: 400 }, false],
    [undefined, false], // a note of no refusal (an item deleted elsewhere)
  ]) {
    c.box.showSaveNote('the reason', e);
    assert.ok(c.shown('d-save-note'));
    assert.equal(c.els['d-save-text'].textContent, 'the reason');
    assert.equal(c.shown('d-save-retry'), waits, `${JSON.stringify(e)}: ${waits ? 'what waits has no way to be sent from the card' : 'a refusal no resend helps is offered one'}`);
  }
  c.box.showSaveNote('the reason', { status: 503 });
  c.els['d-save-retry'].onclick();
  assert.equal(c.calls.retries, 1, '«Send again» does not resend the queue');
  c.box.showSaveNote(null);
  assert.ok(!c.shown('d-save-note') && !c.shown('d-save-retry'), 'the note or its button stays once nothing is refused');
});

test('what the note advises is the label of its own button, not a badge the card may cover', () => {
  const btn = html.match(/<div id="d-save-note"[^>]*><span id="d-save-text"><\/span><button type="button" id="d-save-retry" class="save-retry hidden">([^<]+)<\/button><\/div>/);
  assert.ok(btn, 'the note has no button of its own');
  const label = btn[1];
  assert.match(core, new RegExp(`set\\('#d-save-retry', 'textContent', '${label}'\\)`), 'the button is not translated with the static page');
  const tr = (s) => `ru:${s}`;
  const box = { tr, refusalLine: () => 'refused' };
  vm.runInNewContext([take('function editRefusedText('), take('function createRefusedText(')].join('\n'), box);
  for (const said of [box.editRefusedText({ status: 500 }), box.createRefusedText({ status: 502 })]) {
    assert.ok(said.includes(`“${label}”`), `the advice names something else than the button: ${said}`);
    assert.doesNotMatch(said, /at the top/, 'the advice still points at the top bar');
  }
  // and in Russian the advice names the button's Russian label
  const ru = (en) => { const m = core.match(new RegExp(`'${en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}': '([^']+)'`)); assert.ok(m, `no translation for ${en}`); return m[1]; };
  const ruLabel = ru(label);
  for (const en of src.match(/tr\('The (?:change is not saved|task is not created) yet: the board answered with an error[^']+'\)/g).map((s) => s.slice(4, -2))) {
    assert.ok(ru(en).includes(`«${ruLabel}»`), `the Russian advice does not name «${ruLabel}»: ${ru(en)}`);
  }
});

test('an open label palette follows «+ label» when the note pushes the card\'s fields down', () => {
  const c = card();
  const add = fakeEl({ left: 73, top: 157, right: 140, bottom: 180, width: 67, height: 23 });
  const picker = fakeEl();
  c.els['lbl-add'] = add;
  c.els['lbl-picker'] = picker;
  c.els['d-labels'] = fakeEl({ left: 18, top: 157, right: 372, bottom: 180, width: 354, height: 23 });
  c.box.placeLabelPicker();
  assert.equal(picker.style.top, '186px');
  assert.equal(picker.style.left, '73px');
  // the note shows: the row moved down by its height — the palette goes with it, or it covers the row of labels
  add.rect = { ...add.rect, top: 233, bottom: 256 };
  c.box.showSaveNote('the reason', { status: 500 });
  assert.equal(picker.style.top, '262px', 'the palette stayed where the row of labels was');
  // a card with no «+ label» drawn (locked) places it by the row of labels; a narrow window keeps it inside
  add.rect = null;
  c.box.window.innerWidth = 250;
  c.box.placeLabelPicker();
  assert.equal(picker.style.top, '186px');
  assert.equal(picker.style.left, '10px');
  delete c.els['lbl-picker'];
  c.box.placeLabelPicker(); // no palette open: nothing to place, and no error
});

const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
test('the palette is placed by one rule: when it opens and when the row of labels is drawn again', () => {
  const drawer = code(src);
  const body = (head) => { const at = drawer.indexOf(head); assert.ok(at >= 0, `${head} is gone`); return drawer.slice(at, drawer.indexOf('\n}\n', at)); };
  assert.match(body('function openLabelPicker('), /placeLabelPicker\(picker\)/, 'the palette opens by a rule of its own');
  assert.doesNotMatch(body('function openLabelPicker('), /style\.top/, 'the palette opens by a rule of its own');
  assert.match(body('function renderDrawerLabels('), /placeLabelPicker\(\)/, 'a picked label moves «+ label», and the palette stays behind');
});
