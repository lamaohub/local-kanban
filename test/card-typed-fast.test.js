import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { canRetry, changedFields, createCommentKeys, createRefusedTyped, createTurns, createUnsentEdits, refusalLine, refusalText, refusedFields } from '../public/js/unsaved.js';

const src = readFileSync(new URL('../public/js/drawer.js', import.meta.url), 'utf8');
const take = (head, end = '\n}\n') => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is gone from drawer.js`);
  return src.slice(at, src.indexOf(end, at) + end.length).replace(/^export /, '');
};
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => { setImmediate(r); }); };

function page(tasks = []) {
  const els = {};
  const el = () => {
    const classes = new Set();
    return { value: '', textContent: '', innerHTML: '', dataset: {}, focus() {}, blur() {}, contains: () => false,
      classList: { add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)), contains: (c) => classes.has(c),
        toggle: (c, on) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); } },
      querySelector: () => null };
  };
  const db = new Map(tasks.map((t) => [t.key, { id: 1, project: 'vv', status: 'todo', priority: 0, labels: [], description: '', ...t }]));
  const made = new Map();
  const held = []; // requests the test lets go itself
  const timers = new Map();
  let n = 1;
  const box = {
    $: (id) => (els[id] ||= el()),
    document: { activeElement: null, querySelectorAll: () => [] },
    state: { drawerKey: null, openingKey: null, drawerProject: 'vv', slug: 'vv', tasks: [], projects: [] },
    ALL: '*', selectedIds: new Set(), DrawerSync: { cardLocked: () => false }, tr: (s) => s, seg: String,
    canRetry, changedFields, refusalLine, refusalText, refusedFields,
    unsentOf: () => [], esc: String, formKeys: createCommentKeys(),
    hold: () => false, // (method, key) → true: the answer waits in `held`
    api: (method, path, body) => {
      const key = path.split('/')[3];
      const answer = () => {
        if (method === 'POST' && made.has(body.client_key)) return { ...made.get(body.client_key), repeated: true };
        if (method === 'POST') { const t = { id: 9, key: 'VV-9', priority: 0, labels: [], status: 'backlog', pinned: 0, ...body, title: body.title || 'untitled' }; db.set(t.key, t); made.set(body.client_key, t); return { ...t }; }
        if (method === 'PATCH') { const { description_base: _b, ...f } = body; Object.assign(db.get(key), f); }
        return { ...db.get(key) };
      };
      if (!box.hold(method, key)) return Promise.resolve().then(answer);
      return new Promise((ok, fail) => { held.push({ method, key, go: () => ok(answer()), fail, lose: () => { answer(); fail(Object.assign(new Error('Failed to fetch'), { offline: true })); } }); });
    },
    setTimeout: (fn, ms) => { timers.set(n, { fn, ms }); return n++; },
    clearTimeout: (id) => { timers.delete(id); },
    selVal: (id) => (id === 'd-status' ? 'backlog' : '0'),
    unsentEdits: createUnsentEdits(), refusedTyped: createRefusedTyped(), editInTurn: createTurns(),
    descConflicts: new Map(), descSending: new Map(), queuedBase: new Map(),
    resends: [],
    retryUnsaved: async () => { for (const k of box.resends.splice(0)) await box.api('PATCH', `/api/tasks/${k}`, box.unsentEdits.get(k)); },
    queueTaskEdit: (k, f) => { box.unsentEdits.fail(k, f); box.resends.push(k); },
    queueCreate: (id, body, pend) => { box.unsentCreates.set(id, { body, pend }); },
  };
  const code = ['let newFormId = 0; let creatingForm = null; let createFailedForm = null; let pendingAttachments = []; let autosaveTimer = null; let openSeq = 0; let fullNext = null;',
    'let drawerLocked = false; let drawerLabels = []; let drawerLinks = []; let drawerSnapshot = null; let drawerFresh = null; let drawerStatus = null; let drawerPinned = 0; let drawerTask = null;',
    'let branchAsk = 0; let descOutside = false; let timelineStatus = null; let commentsRead = null; let cardChat = null; let tabsFor = null; let formCreated = null; let refusedNote = null;',
    'var unsentCreates = new Map(); const leftForms = new Map();',
    take('const drawerShown = ', ';\n'), take('const fieldsSnapshot = ', '});\n'),
    ...['export function openDrawer(', 'export function openDrawerNew(', 'export function closeDrawer(', 'function newTaskHasContent(', 'export function scheduleAutosave(',
      'export async function doAutosave(', 'function formToSave(', 'async function doAutosaveOnce(', 'async function createTask(', 'function descBaseOf(', 'function paintDescConflict(', 'export async function renderBranchRow(', 'function descSent('].map((h) => take(h)),
    ...(src.includes('function flushPendingEdit(') ? [take('function flushPendingEdit('), take('function leaveNewForm(')] : [])].join('\n');
  for (const [, name] of code.matchAll(/(?<![.\w$])([a-z]\w+)\(/g)) {
    if (!(name in box) && !new RegExp(`function ${name}\\(|(const|let|var) ${name}\\b`).test(code) && !['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'requestAnimationFrame'].includes(name)) box[name] = () => undefined;
  }
  box.requestAnimationFrame = () => {};
  vm.runInNewContext(code, box);
  box.$('drawer').classList.add('hidden');
  const type = (id, text) => { box.$(id).value += text; box.scheduleAutosave(); };
  const pause = async () => { const due = [...timers.values()].filter((t) => t.ms === 450); timers.clear(); for (const t of due) t.fn(); await settle(); };
  const letGo = async (method) => { const i = held.findIndex((h) => h.method === method); assert.ok(i >= 0, `no ${method} on its way`); held.splice(i, 1)[0].go(); await settle(); };
  return { box, db, held, type, pause, letGo, open: async (k) => { box.openDrawer(k); await settle(); } };
}

test('«+» pressed within the pause of an edit saves the edit first', async () => {
  const p = page([{ key: 'VV-1', title: 'one', description: 'old' }]);
  await p.open('VV-1');
  p.type('d-desc', ' and new');
  p.box.openDrawerNew('todo');
  await p.pause();
  assert.equal(p.db.get('VV-1').description, 'old and new', 'the words typed right before «+» are gone');
  assert.equal(p.db.size, 1, 'the empty form «+» created a task');
});

test('a click on the card already open does not put the saved text over the words just typed', async () => {
  const p = page([{ key: 'VV-1', title: 'one', description: 'old' }]);
  await p.open('VV-1');
  p.type('d-desc', ' and new');
  await p.open('VV-1');
  await p.pause();
  assert.equal(p.db.get('VV-1').description, 'old and new');
  assert.equal(p.box.$('d-desc').value, 'old and new');
});

test('words typed while another card opens slowly are saved in their own task', async () => {
  const p = page([{ key: 'VV-1', title: 'one', description: 'old' }, { key: 'VV-2', title: 'two', description: 'other' }]);
  await p.open('VV-1');
  p.box.hold = (m, k) => m === 'GET' && k === 'VV-2';
  await p.open('VV-2');
  p.type('d-desc', ' and new');
  await p.letGo('GET');
  await p.pause();
  assert.equal(p.box.state.drawerKey, 'VV-2');
  assert.equal(p.db.get('VV-1').description, 'old and new', 'the words went with the fields of the card left');
  assert.equal(p.db.get('VV-2').description, 'other');
});

test('a card opened again while its save is on the way is read after it, not before', async () => {
  const p = page([{ key: 'VV-1', title: 'one', description: 'old' }, { key: 'VV-2', title: 'two' }]);
  await p.open('VV-1');
  p.box.hold = (m) => m === 'PATCH';
  p.type('d-desc', ' and new');
  await p.pause();
  await p.open('VV-2');
  await p.open('VV-1');
  await p.letGo('PATCH');
  p.box.hold = () => false;
  assert.equal(p.box.state.drawerKey, 'VV-1', 'the card did not open once its save was answered');
  assert.equal(p.box.$('d-desc').value, 'old and new', 'the card shows the text from before the save');
  await p.box.doAutosave(); // any next click in the card: a label, the priority
  await settle();
  assert.equal(p.db.get('VV-1').description, 'old and new', 'the next click in the card sent the old text back');
});

test('a title typed on while the task is being created is saved without one more key', async () => {
  const p = page();
  p.box.openDrawerNew('backlog');
  p.box.hold = (m) => m === 'POST';
  p.type('d-title', 'F'); // creates at the first letter
  await settle();
  p.type('d-title', 'ix the header');
  await p.pause(); // the pause passes before the answer
  await p.letGo('POST');
  await p.pause();
  assert.equal(p.db.get('VV-9').title, 'Fix the header');
});

test('the form «+» closed or left for another one before its answer keeps what was typed', async () => {
  for (const leave of ['close', 'again', 'card']) {
    const p = page([{ key: 'VV-1', title: 'one' }]);
    p.box.openDrawerNew('backlog');
    p.box.hold = (m) => m === 'POST';
    p.type('d-title', 'F');
    await settle();
    p.type('d-title', 'ix the header');
    p.type('d-desc', 'it jumps');
    if (leave === 'close') p.box.closeDrawer(); else if (leave === 'again') p.box.openDrawerNew('todo'); else await p.open('VV-1');
    await p.letGo('POST');
    await p.pause();
    assert.equal(p.db.get('VV-9').title, 'Fix the header', `${leave}: the task kept only the letter it was created by`);
    assert.equal(p.db.get('VV-9').description, 'it jumps', leave);
  }
});

test('a form left while its creation fails waits in the queue with everything typed', async () => {
  const p = page();
  p.box.openDrawerNew('backlog');
  p.box.hold = (m) => m === 'POST';
  p.type('d-title', 'F');
  await settle();
  p.type('d-title', 'ix the header');
  p.box.closeDrawer();
  p.held.shift().fail(Object.assign(new Error('Failed to fetch'), { offline: true }));
  await settle();
  assert.equal([...p.box.unsentCreates.values()][0]?.body.title, 'Fix the header');
});

test('the form of a new task holds nothing of the card it took the place of', async () => {
  const p = page([{ key: 'VV-1', title: 'one', description: 'old' }]);
  await p.open('VV-1');
  for (const id of ['d-profile', 'd-branch', 'd-desc-conflict']) { p.box.$(id).classList.remove('hidden'); p.box.$(id).innerHTML = '<button>of VV-1</button>'; }
  p.box.openDrawerNew('todo');
  for (const id of ['d-profile', 'd-branch', 'd-desc-conflict']) assert.ok(p.box.$(id).classList.contains('hidden'), `${id} of the card before stays in the form and changes that task`);
});

test('a task whose answer was lost is not made twice, and what was typed after it is saved in it', async () => {
  for (const left of [false, true]) {
    const p = page();
    p.box.openDrawerNew('backlog');
    p.box.hold = (m) => m === 'POST';
    p.type('d-title', 'F');
    await settle();
    p.type('d-title', 'ix the header');
    if (left) p.box.closeDrawer();
    p.held.shift().lose();
    await settle();
    p.box.hold = () => false;
    if (left) { const [[form, job]] = [...p.box.unsentCreates]; await p.box.createTask(form, job.body, job.pend); }
    else await p.pause();
    await p.pause();
    assert.equal(p.db.size, 1, 'a second task was made');
    assert.equal(p.db.get('VV-9').title, 'Fix the header', `${left ? 'left' : 'open'}: the task kept the words of the lost send`);
  }
});

test('a task taken into work before its form heard of it is not put back', async () => {
  const p = page();
  p.box.openDrawerNew('backlog');
  p.box.hold = (m) => m === 'POST';
  p.type('d-title', 'Fix');
  await settle();
  p.box.closeDrawer();
  p.held.shift().lose();
  await settle();
  p.db.get('VV-9').status = 'prep';
  p.box.hold = () => false;
  const [[form, job]] = [...p.box.unsentCreates];
  await p.box.createTask(form, { ...job.body, status: 'backlog' }, job.pend);
  await settle();
  assert.equal(p.db.get('VV-9').status, 'prep');
});
