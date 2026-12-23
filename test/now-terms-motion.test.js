// small DOM (test/mini-dom.js), with the real look-pace.js run in the same context on a clock the test moves.
// - the words of a column — its head, its task rows, the terminal's state — fade in only when they change: the same
//   words every look stand still, and the first ones just show;
// - nothing moves for one who asked the system for less motion;
//   measured, not taken as 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerField } from '../public/js/term-input-rules.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Element, miniDocument } from './mini-dom.js';
import { wholeAnswer } from '../public/js/term-delta.js';
import { otherBoardLine, termControls } from '../public/js/term-owner-rules.js';
import { LOOK_REST_MAX_MS } from '../public/js/look-pace.js';

const strip = (file) => readFileSync(new URL(`../public/js/${file}`, import.meta.url), 'utf8')
  .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');

function columns({ reduced = false, terminal = async () => ({ same: true }) } = {}) {
  const doc = miniDocument();
  const timers = [];
  let now = 10_000_000;
  class Clock extends Date { static now() { return now; } }
  const world = { doc, timers, reduced, looks: 0, advance: (ms) => { now += ms; } };
  const noop = () => {};
  const ctx = {
    Element, document: doc, URLSearchParams, Date: Clock, getComputedStyle: () => ({}),
    matchMedia: (q) => ({ matches: q.includes('reduced-motion') ? world.reduced : false }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: noop,
    localStore: { getItem: () => null, setItem: noop },
    state: { slug: '#now' }, NOW: '#now', $: () => doc.createElement('div'),
    esc: (s) => String(s), tr: (s) => s, ic: () => '', seg: (s) => s,
    api: async (method, url) => { world.looks++; return terminal(url, world); },
    getSetting: () => 'terminal', setClaudeView: noop, mountChat: () => ({ show: noop, destroy: noop }),
    TERM_ACTIVITY: { busy: 'Working', idle: 'Waits for you' }, TERM_KEYS: [], IMAGE_ACCEPT: 'image/png',
    cardTermSession: () => null, endedWords: () => 'Ended', growTermInput: noop, openTerminalOf: noop, rolledBy: () => 0,
    sayRefused: noop, setTermHint: noop, takeTermHint: () => false, wireTermImages: noop, resumeOnBoard: async () => false,
    popLayer: noop, pushLayer: noop, styledAlert: noop, styledConfirm: async () => true, refusalLine: () => '', refusalText: () => ({}),
    wireTermCopy: noop, holdUntil: () => 0, reprinted: () => true, wholeAnswer, otherBoardLine, termControls, answerField,
  };
  vm.runInNewContext(`${strip('look-pace.js')}\n${strip('now-terms.js')}
this.syncColumns = syncColumns; this.cols = cols; this.look = look;`, ctx);
  const box = doc.createElement('div');
  doc.root.appendChild(box);
  world.cols = ctx.cols;
  world.look = ctx.look;
  world.sync = (runs) => {
    doc.animations.length = 0;
    ctx.syncColumns(box, runs, {
      head: (run) => `<span class="now-proj">${run.project}</span><span class="now-of">handed in ${run.handed} of ${run.tasks.length}</span>`,
      tasks: (run) => run.tasks.map((t) => `<div class="now-row" data-key="${t.key}" tabindex="0" role="button">`
        + `<span class="now-main"><span class="now-t"><span class="now-key">${t.key}</span></span><span class="now-sub">${t.line}</span></span></div>`).join(''),
    });
    return doc.animations;
  };
  return world;
}

const task = (key, line, status = 'doing') => ({ key, line, status, focus: false });
const run = (tasks, over = {}) => ({ session: 'sess-1', board: true, stale: false, project: 'kb', handed: 0, tasks, ...over });
const moved = (moves) => moves.map((a) => `${a.el.className}: ${a.el.textContent}`);

test('a column\'s head and task rows fade in only what changed', () => {
  const w = columns();
  const rows = [task('K-1', 'Doing'), task('K-2', 'In the queue', 'todo')];
  assert.deepEqual(moved(w.sync([run(rows)])), [], 'the first words of a column moved');
  const col = w.cols.get('sess-1');
  assert.equal(col.el.querySelectorAll('.now-row').length, 2, 'the stand-in column drew no task rows');
  const parts = () => [...col.el.querySelectorAll('.now-row'), ...col.el.querySelector('.now-col-head').children];
  const before = parts();
  assert.deepEqual(moved(w.sync([run(rows)])), [], 'the same head and rows moved on a repaint');
  assert.deepEqual(moved(w.sync([run(rows)])), [], 'the same head and rows moved on a repaint');
  assert.ok(parts().every((el, i) => el === before[i]), 'the same head or rows were put anew on a repaint');
  // a task handed in: the head's count and that row's line change — only they fade in
  const handed = [task('K-1', 'Review', 'review'), task('K-2', 'In the queue', 'todo')];
  assert.deepEqual(moved(w.sync([run(handed, { handed: 1 })])), ['now-of: handed in 1 of 2', 'now-sub: Review']);
  assert.ok(w.doc.animations.every((a) => a.frames[0].opacity === 0 && !a.frames[0].transform), 'a changed word does not fade in');
  // a task joins the batch: its row rises, the others stand
  const joined = [...handed, task('K-3', 'In the queue', 'todo')];
  const moves = w.sync([run(joined, { handed: 1 })]);
  assert.deepEqual(moved(moves), ['now-of: handed in 1 of 3', 'now-row: K-3In the queue']);
  assert.equal(moves[1].frames[0].transform, 'translateY(6px)', 'a row come in does not rise');
});

test('the terminal\'s state in a column\'s head fades in when it changes, not on every look', async () => {
  let activity = 'busy';
  let v = 0;
  const w = columns({ terminal: async () => ({ session: 'sess-1', activity, screen: `screen ${++v}`, v: `v${v}`, cols: 80 }) });
  w.sync([run([task('K-1', 'Doing')])]);
  const col = w.cols.get('sess-1');
  const state = col.el.querySelector('.term-state');
  const look = async () => { w.doc.animations.length = 0; col.seen = null; await w.look(col); return moved(w.doc.animations); };
  assert.deepEqual(await look(), [], 'the first state word moved');
  assert.equal(state.textContent, 'Working');
  assert.deepEqual(await look(), [], 'the same state word moved on a look that brought a new screen');
  activity = 'idle';
  assert.deepEqual(await look(), ['term-state live calm: Waits for you']);
  assert.deepEqual(await look(), [], 'the same state word moved again on the next look');
});

test('nothing in a column moves for one who asked for less motion', async () => {
  let activity = 'busy';
  const w = columns({ reduced: true, terminal: async () => ({ session: 'sess-1', activity, screen: activity, v: activity, cols: 80 }) });
  w.sync([run([task('K-1', 'Doing')])]);
  const col = w.cols.get('sess-1');
  await w.look(col);
  activity = 'idle';
  col.seen = null;
  await w.look(col);
  w.sync([run([task('K-1', 'Review', 'review'), task('K-2', 'In the queue', 'todo')], { handed: 1 })]);
  assert.equal(col.el.querySelector('.term-state').textContent, 'Waits for you');
  assert.deepEqual(moved(w.doc.animations), [], 'a column moved for prefers-reduced-motion');
});

// queue longer — the slowest screen of the round sets the rest
test('after a slow round of looks the columns rest twice its time; after a quick one, the usual second', async () => {
  let slow = 3000;
  const w = columns({ terminal: async (url, world) => { world.advance(slow); return { same: true }; } });
  w.sync([run([task('K-1', 'Doing')])]);
  const next = async () => {
    const t = w.timers.at(-1);
    w.timers.length = 0;
    await t.fn();
    return w.timers.at(-1)?.ms;
  };
  assert.equal(w.timers.at(-1).ms, 0, 'the columns do not look at once');
  assert.equal(await next(), 6000, 'a round of 3 s was followed by a look a second later');
  assert.equal(w.looks, 1, 'the round did not look at the terminal');
  slow = 100;
  assert.equal(await next(), 1000, 'a quick round kept the rest of the slow one');
  slow = 30_000;
  assert.equal(await next(), LOOK_REST_MAX_MS, 'a round of 30 s kept the columns away past the most');
});
