// live picture of the setting that was clicked (public/js/settings-scenes.js). The real code of the page runs here (vm) on
// stubs: every picture of every row is drawn in each of its states, its words have their Russian, and the picture follows
// a click and a change, never the mouse passing over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DEFAULT_TEMPLATES } from '../public/js/at-rules.js';
import { scanReady } from '../public/js/onboarding-rules.js';

const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
const settings = read('js/settings.js');
const core = read('js/core.js');
const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
const cut = (s, head, end) => { const at = s.indexOf(head); assert.ok(at >= 0, `${head} is gone`); return s.slice(at, s.indexOf(end, at) + end.length); };
const dict = new Function(`return ${cut(core, 'const I18N_RU = ', '\n};').slice('const I18N_RU = '.length)}`)();

const words = new Set();
const icons = new Set();
const body = (src) => src.replace(/^import [\s\S]*?;$/gm, '').replace(/^export \{[^}]*\};$/gm, '').replace(/^export /gm, '');
const page = {
  ALL_STATUSES: [['todo', 'To do'], ['doing', 'Doing'], ['ready', 'Ready to ship'], ['deploy', 'Deploy'], ['review', 'Review'], ['done', 'Done']],
  esc: (s) => String(s), ic: (name) => { icons.add(name); return `<svg data-i="${name}"></svg>`; }, tr: (s) => { words.add(s); return `·${s}`; }, scanReady, DEFAULT_TEMPLATES,
};
// each module in a scope of its own, as on the page: both name their statuses STATUS
vm.runInNewContext(`const wizard = (() => { ${body(read('js/onboarding-scenes.js'))}
  return { KEY, OTHERS, TASK, caption, dot, part: a, sceneScan, sceneSync, sceneWatch, sceneWay, win }; })();
  this.out = (() => { const { KEY, OTHERS, TASK, caption, dot, part, sceneScan, sceneSync, sceneWatch, sceneWay, win } = wizard; ${body(read('js/settings-scenes.js'))}
  return { settingScene, SCENE_IDS }; })();`, page);
const { settingScene, SCENE_IDS } = page.out;

const THEMES = [{ v: 'system', label: 'System', sw: ['#1', '#2', '#3'] }, { v: 'light', label: 'Light', sw: ['#4', '#5', '#6'] }, { v: 'dark', label: 'Dark', sw: ['#7', '#8', '#9'] }];
const STATES = {
  startScreen: ['dashboard', 'chaos', 'last'].map((value) => ({ value })), dashRange: ['week', 'month', 'half', 'year'].map((value) => ({ value })),
  theme: ['system', 'light', 'dark'].map((value) => ({ value, themes: THEMES })), permission: ['auto', 'acceptEdits', 'manual', 'plan'].map((value) => ({ value })),
  launch: ['board', 'terminal', 'desktop', 'copy'].map((way) => ({ way, prompt: 'MA-3', note: 'n', view: 'chat' })), chatView: [{ view: 'chat' }, { view: 'terminal' }],
  mind: [-1, 0, 4].map((level) => ({ level, levels: 5, model: 'm', effort: 'e' })), scan: [{ lines: null }, { lines: [] }, { lines: [{ id: 'claude', text: 'x', mark: 'ok' }] }],
};
const statesOf = (id) => STATES[id] || [{ on: true, label: 'L' }, { on: false, label: '' }];

test('every picture is drawn in every state, and a value it does not know breaks none', () => {
  assert.ok(SCENE_IDS.length > 20);
  for (const id of SCENE_IDS) {
    for (const v of [...statesOf(id), ...statesOf(id).map((s) => ({ ...s, changed: true }))]) {
      const html = settingScene(id, v);
      assert.ok(html.length > 60, `${id} ${JSON.stringify(v)} draws nothing`);
      assert.doesNotMatch(html, /undefined|NaN|\[object/, `${id} ${JSON.stringify(v)}`);
      assert.equal((html.match(/<div/g) || []).length, (html.match(/<\/div>/g) || []).length, `${id}: a tag is left open`);
    }
    assert.ok(settingScene(id, { value: 'a value of tomorrow' }).length > 0, id);
  }
  assert.equal(settingScene('no such setting'), '');
  assert.equal(settingScene('constructor'), '');
});

test('a switch changes its picture: what it hides leaves an outline, named only right after the switch', () => {
  for (const id of ['keepDrawer', 'glyphs', 'compactCards', 'linkLines', 'soundReview', 'soundDone', 'notify', 'call', 'gate', 'share', 'usage', 'limits', 'editor', 'automations', 'health']) {
    assert.notEqual(settingScene(id, { on: true, label: 'L' }), settingScene(id, { on: false }), `the picture of ${id} is the same on and off`);
  }
  assert.match(settingScene('usage', { on: false, changed: true }), /hides this/);
  assert.doesNotMatch(settingScene('usage', { on: false }), /hides this/);
  assert.match(settingScene('usage', { on: true, changed: true }), /onb-changed/);
  // with the wait for the word the task stops before the deploy; without it there is no such step
  const gate = (on) => [...settingScene('gate', { on }).matchAll(/dot s-(\w+)/g)].map((m) => m[1]).slice(0, 4);
  assert.deepEqual(gate(true), ['doing', 'ready', 'deploy', 'review']);
  assert.deepEqual(gate(false), ['doing', 'deploy', 'review']);
});

test('every word of the pictures and of the menu has its Russian, every icon is in the registry', () => {
  for (const id of SCENE_IDS) for (const v of statesOf(id)) { settingScene(id, v); settingScene(id, { ...v, changed: true, check: true }); }
  const groups = cut(settings, 'const SM_GROUPS = [', '\n];');
  for (const m of groups.matchAll(/tr\('([^']+)'\)/g)) words.add(m[1]);
  for (const m of groups.matchAll(/', '(\w+)'(?:, '([^']+)')?\],/g)) { icons.add(m[1]); if (m[2]) words.add(m[2]); }
  const own = new Set(['n', 'System', 'Light', 'Dark']);
  assert.deepEqual([...words].filter((w) => w && !(w in dict) && !own.has(w)), [], 'these stay English on a Russian board');
  const registry = cut(core, 'const ICONS = {', '\n};');
  assert.deepEqual([...icons].filter((i) => !new RegExp(`\\n  ${i}: '`).test(registry)), [], 'no such icon');
});

test('every section of the menu is drawn, and each picture named by a row or a section is there', () => {
  const ids = [...cut(settings, 'const SM_GROUPS = [', '\n];').matchAll(/^ {4}\['(\w+)'/gm)].map((m) => m[1]);
  assert.equal(ids.length, 16);
  assert.equal(new Set(ids).size, 16);
  for (const id of ids.filter((x) => x !== 'about')) assert.match(settings, new RegExp(`sec === '${id}'`), `${id} opens «About»`);
  const alias = new Function(`return ${cut(settings, 'const SCENE_OF = ', ';').slice('const SCENE_OF = '.length)}`)();
  const first = new Function(`return ${cut(settings, 'const STAGE_FIRST = ', ';').slice('const STAGE_FIRST = '.length)}`)();
  const named = [...(settings + read('js/share.js')).matchAll(/data-scene="(\w+)"/g)].map((m) => m[1]);
  assert.ok(named.length > 25);
  for (const id of [...named, ...Object.values(first)]) assert.ok(SCENE_IDS.includes(alias[id] || id), `no picture «${id}»`);
  for (const [sec, id] of Object.entries(first)) { assert.ok(ids.includes(sec), sec); assert.ok(named.includes(id), `${sec} opens on a picture no row has`); }
});

/** The real showScene and wireStage on stubs: one row, its picture as the values say. */
function stagePage() {
  const cls = () => { const s = new Set(); return { add: (c) => s.add(c), remove: (c) => s.delete(c), contains: (c) => s.has(c) }; };
  const row = { dataset: { scene: 'usage' }, classList: cls(), querySelector: () => ({ firstChild: { textContent: 'Claude usage' } }) };
  const listeners = [];
  const bodyEl = { dataset: { sec: 'claude' }, isConnected: true, querySelector: (s) => (s.includes('"usage"') ? row : null), querySelectorAll: () => [], addEventListener: (t, f, capture) => listeners.push([t, f, capture]) };
  let html = ''; let drawn = 0;
  const box = { shown: true, getClientRects() { return this.shown ? [1] : []; }, get innerHTML() { return html; }, set innerHTML(v) { html = v; drawn++; } };
  const later = [];
  const ctx = { $: (id) => ({ 'sm-stage': box, 'sm-body': bodyEl })[id], esc: String, value: true, setTimeout: (f) => later.push(f), SM_SECTIONS: [],
    settingScene: (id, v) => `[${id} ${v.on}${v.changed ? ' changed' : ''}]` };
  vm.runInNewContext(`const SCENE_OF = {}; let stage = { id: '', html: '' }; const sceneValues = () => ({ on: value });
    ${cut(settings, 'function showScene(', '\n}\n')} ${cut(settings, 'function wireStage(', '\n}\n')} this.wire = wireStage;`, ctx);
  ctx.wire(bodyEl);
  /** `at` — what was clicked: the words of the row, its switch, or an option of a list. Answers whether it was let through. */
  const fire = (type, at = 'words') => {
    let through = true;
    const target = { closest: (s) => (s === '[data-scene]' ? row : s === 'label.set-row' ? (at === 'option' ? null : row) : s === 'input' ? (at === 'switch' ? {} : null) : at === 'option' ? {} : null) };
    for (const [t, f] of listeners) if (t === type) f({ type, target, preventDefault: () => { through = false; } });
    later.splice(0).forEach((f) => f());
    return through;
  };
  return { box, ctx, fire, listeners, row, html: () => html, drawn: () => drawn };
}

test('a click shows the picture of the row once, a change of the setting draws it anew and marked', () => {
  const p = stagePage();
  p.fire('focusin'); p.fire('click');
  assert.match(p.html(), /Claude usage<\/div>.*\[usage true\]/);
  assert.equal(p.drawn(), 1, 'the same picture starts over at every click');
  assert.ok(p.row.classList.contains('on'), 'the row on show is not lit');
  p.ctx.value = false;
  p.fire('change');
  assert.match(p.html(), /\[usage false changed\]/, 'the switch does not reach the picture');
  p.fire('click');
  assert.equal(p.drawn(), 2, 'a click after the switch wiped its mark');
  p.ctx.value = true;
  p.fire('click', 'option'); // an option of a list of the board: it fires no `change`
  assert.match(p.html(), /\[usage true changed\]/, 'an option picked in a list does not reach the picture');
});

// the owner: looking through the pictures flipped every setting on the way — a row is the <label> of its switch
test('a click on the words of a row shows the picture and switches nothing; the switch itself, and a row with no picture beside it, do', () => {
  const p = stagePage();
  assert.equal(p.fire('click'), false, 'a click on the words flips the setting');
  assert.match(p.html(), /\[usage true\]/, 'the click that switches nothing shows no picture either');
  assert.equal(p.fire('click', 'switch'), true, 'the switch does not switch');
  assert.equal(p.fire('click', 'option'), true);
  p.box.shown = false;
  assert.equal(p.fire('click'), true, 'a tap on a row of a phone does nothing at all');
});

test('the picture follows the click and the focus, never the mouse passing over, and hears a list that keeps its clicks', () => {
  const { listeners } = stagePage();
  assert.deepEqual([...new Set(listeners.map(([t]) => t))].sort(), ['change', 'click', 'focusin']);
  assert.deepEqual(listeners.filter(([, , capture]) => capture === true).map(([t]) => t).sort(), ['change', 'click', 'focusin'], 'buildSelect stops its clicks: without capture they never come');
  assert.doesNotMatch(read('js/settings-scenes.js') + cut(settings, 'const STAGE_FIRST', 'function openStage('), /(?:pointer|mouse)(?:enter|over|leave|out|move)\b/i);
});

test('nothing in the pictures loops, and every one that moves stands still under «reduce motion»', () => {
  const at = css.indexOf('.sm-stage .onb-scene');
  const own = css.slice(at, css.indexOf('@media (max-width: 900px)', at));
  const still = cut(own, '@media (prefers-reduced-motion: reduce) {', '\n}');
  const moving = [...own.replace(still, '').matchAll(/(\.ss-[^{}]*)\{([^{}]*animation:[^{}]*)\}/g)];
  assert.ok(moving.length >= 8, 'the pictures do not move at all');
  for (const [, sel, rule] of moving) {
    assert.doesNotMatch(rule, /infinite/, sel);
    for (const s of sel.split(',')) assert.ok(still.includes(s.trim()), `${s.trim()} moves under «reduce motion»`);
  }
  for (const [, , frames] of own.matchAll(/@keyframes (ss-\w+) \{((?:[^{}]*\{[^{}]*\})+)/g)) {
    assert.deepEqual([...frames.matchAll(/([a-z-]+):/g)].map((m) => m[1]).filter((x) => !['opacity', 'transform'].includes(x)), [], 'only transform and opacity');
  }
});
