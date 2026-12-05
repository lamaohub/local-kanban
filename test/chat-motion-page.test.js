// the real leaves it moves by (chat-motion-rules.js, look-pace.js). test/chat-motion.test.js checks the leaf; this
// checks what the chat does with it — what a browser would see moving:
//   blocks flickered on every look when the chat moved them all);
// - nothing moves for one who asked the system for less motion, nor after «Show earlier», nor in another session;
// - the chat glides only for a reader at its end — one who scrolled up keeps the words they read still;
// - after a slow `same` answer the chat rests too: the stream and the lit chat's own look wait it out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Element, miniDocument } from './mini-dom.js';
import { freshBlocks, glideBy, liveChanged } from '../public/js/chat-motion-rules.js';
import { intoField, leftoverWords } from '../public/js/ask-rules.js';
import { otherBoardLine } from '../public/js/term-owner-rules.js';
import { paceStep, paceWords, stalled } from '../public/js/pace-rules.js';

const VIEW_H = 600;
const BLOCK_H = 40; // a block of a turn: a turn is as tall as its blocks
const ROW_H = 30;

const settle = () => new Promise((r) => setImmediate(r));

/** A column's chat (it scrolls its own list) on a page laid out a turn under another. */
function chatPage(answer, { reduced = false, clock = null } = {}) {
  const doc = miniDocument();
  const timers = [];
  const page = { doc, timers, asked: 0, reduced };
  // the height of what the list holds, and where each of its children stands in the view
  const tall = (el) => (el._classes().includes('chat-turn') ? BLOCK_H * el.children.length : ROW_H);
  doc.height = (el) => (el === page.log ? el.children.reduce((n, k) => n + tall(k), 0) : 0);
  doc.rect = (el) => {
    if (el === page.log) return { top: 0, height: VIEW_H };
    if (el.parentNode === page.log) {
      let top = -page.log.scrollTop;
      for (const k of page.log.children) { if (k === el) break; top += tall(k); }
      return { top, height: tall(el) };
    }
    return { top: 0, height: 0 };
  };
  // look-pace.js runs in the same context: its clock is the page's (the test's, when it moves one)
  const src = ['look-pace.js', 'chat.js'].map((f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '')).join('\n');
  const noop = () => {};
  const ctx = {
    Element, document: doc, URLSearchParams, structuredClone,
    matchMedia: (q) => ({ matches: q.includes('reduced-motion') ? page.reduced : false }),
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: noop, setInterval: () => 1, clearInterval: noop,
    freshBlocks, glideBy, liveChanged, intoField, leftoverWords, otherBoardLine, paceStep, paceWords, stalled,
    api: async () => { page.asked++; return structuredClone(await answer(page.asked)); },
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), tr: (s) => s, ic: () => '', seg: (s) => s,
    plural: (n, a, b) => (n === 1 ? a : b), refusalLine: () => '', wireTermImages: noop, chatText: (s) => String(s),
    questionAsk: () => null, askBlock: () => null, renderAsks: noop, isSending: () => false, plainLabel: (x) => String(x),
    SHORT_MONTHS: [], matchKey: () => false, modelLabel: () => '', sameModel: () => false, MODELS: [], NARROW: '(max-width: 700px)',
    drawerIsFull: () => false, setDrawerFull: noop, openDrawerFull: noop, setClaudeView: noop, pushLayer: noop, popLayer: noop,
    styledConfirm: async () => false, copyText: async () => true, buildSelect: noop, tokensPhrase: () => '', usageFmt: {},
    ...(clock ? { Date: clock } : {}),
  };
  vm.runInNewContext(`${src}\nthis.mountChat = mountChat;`, ctx);
  const box = doc.createElement('div');
  doc.root.appendChild(box);
  page.chat = ctx.mountChat(box, { key: 'M-1' });
  page.log = box.querySelector('.chat-log');
  page.log.clientHeight = VIEW_H;
  page.queue = box.querySelector('.chat-queue');
  return page;
}

const SID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const at = (k) => `2026-12-01T10:${String(k).padStart(2, '0')}:00Z`;
const turn = (k, ...words) => ({ at: at(k), user: `turn ${k}`, open: false, ms: 3000, items: words.map((text) => ({ kind: 'text', text })) });
const going = (k, ...words) => ({ ...turn(k, ...words), ms: null, open: true }); // the turn Claude is on: no bar yet
const turnsFrom = (from, n) => Array.from({ length: n }, (_, i) => turn(from + i, `done ${from + i}`));
const answer = (over) => ({ session: SID, sessions: [{ session_id: SID, last_seen: 'x' }], turns: turnsFrom(0, 3), earlier_n: 0, queue: [], send: false, state: null, working: false, ...over });

/** The next look of the chat, as the stream asks it — the page's `refresh` after the board said something changed. */
async function look(page) {
  page.doc.animations.length = 0;
  await page.chat.refresh();
  await settle();
  return page.doc.animations;
}
const turnEls = (page) => page.log.querySelectorAll(':scope > .chat-turn');
const glides = (moves) => moves.filter((a) => a.opts?.composite === 'add');

test('a repaint moves what came in — the old blocks stand still', async () => {
  let data = answer({ v: 'v1' });
  const page = chatPage(() => data);
  await settle();
  assert.equal(turnEls(page).length, 3, 'the stand-in chat drew no turns');
  // the same chat drawn anew (the answer changed elsewhere): nothing moves
  data = answer({ v: 'v2' });
  assert.deepEqual((await look(page)).map((m) => m.el.className), [], 'a repaint with nothing new moved the blocks that stood there');
  // Claude's words come in at the end of the last turn
  data = answer({ v: 'v3', turns: [...turnsFrom(0, 2), going(2, 'done 2', 'and one more thing')] });
  await look(page);
  data = answer({ v: 'v4', turns: [...turnsFrom(0, 2), going(2, 'done 2', 'and one more thing', 'and the last one')] });
  const moves = (await look(page)).filter((a) => !glides([a]).length);
  const last = turnEls(page).at(-1).children.at(-1);
  assert.equal(last.textContent, 'and the last one');
  assert.ok(moves.length === 1 && moves[0].el === last, `the repaint moved ${moves.map((a) => a.el.textContent).join(' | ')}, not only the block that came in`);
  assert.equal(moves[0].frames[0].transform, 'translateY(8px)', 'what came in at the end does not rise');
  // a new turn: its blocks rise, the turns over it stay
  data = answer({ v: 'v5', turns: [...turnsFrom(0, 2), going(2, 'done 2', 'and one more thing', 'and the last one'), going(3, 'next')] });
  const next = (await look(page)).filter((a) => !glides([a]).length);
  assert.ok(next.length, 'a new turn came in without moving');
  assert.ok(next.every((a) => turnEls(page).at(-1).contains(a.el)), 'a turn that stood there moved with the new one');
});

test('nothing moves for one who asked for less motion', async () => {
  let data = answer({ v: 'v1', working: true });
  const page = chatPage(() => data, { reduced: true });
  await settle();
  data = answer({ v: 'v2', turns: [...turnsFrom(0, 3), turn(3, 'next')], queue: [{ id: 'q1', text: 'later' }] });
  assert.deepEqual((await look(page)).map((a) => a.el.className), [], 'the chat moved for prefers-reduced-motion');
  assert.equal(turnEls(page).length, 4, 'the new turn is not there at all');
});

test('«Show earlier» moves nothing — not the turns over the first known, not what came in meanwhile', async () => {
  let data = answer({ v: 'v1', turns: turnsFrom(5, 3), earlier_n: 5 });
  const page = chatPage(() => data);
  await settle();
  const more = page.log.querySelector('.chat-earlier');
  assert.ok(more, 'no «Show earlier» to click');
  // the click brings the earlier turns, and the look meanwhile a new turn at the end
  data = answer({ v: 'v2', turns: [...turnsFrom(0, 8), turn(8, 'new at the end')], earlier_n: 0 });
  page.doc.animations.length = 0;
  for (const f of more.listeners.click || []) f();
  await settle(); await settle();
  assert.equal(turnEls(page).length, 9, 'the earlier turns did not come');
  assert.deepEqual(page.doc.animations.map((a) => a.el.className), [], 'the chat moved after «Show earlier»');
});

test('another session of the chat moves nothing', async () => {
  // the newest session of the task changes under the chat (Claude started anew): its chat is drawn, not moved in
  let data = answer({ v: 'v1', turns: turnsFrom(0, 3) });
  const page = chatPage(() => data);
  await settle();
  assert.equal(page.log.scrollTop, 0, 'the short chat scrolled');
  data = answer({ v: 'v2', session: OTHER, sessions: [{ session_id: SID, last_seen: 'x' }, { session_id: OTHER, last_seen: 'y' }],
    turns: turnsFrom(20, 8), queue: [{ id: 'q1', text: 'waiting words' }] });
  const moves = await look(page);
  assert.ok(page.log.scrollTop > 0, 'the stand-in chat of the other session is not long enough to scroll');
  assert.deepEqual(moves.map((a) => a.el.className), [], 'the chat of another session moved in');
});

test('the chat glides for a reader at its end, never for one who scrolled up', async () => {
  // fifteen turns are shown: a new one at the end takes the oldest off the top
  let data = answer({ v: 'v1', turns: [...turnsFrom(0, 14), going(14, 'first words')] });
  const page = chatPage(() => data);
  await settle();
  const end = () => page.log.scrollHeight - page.log.clientHeight;
  assert.equal(page.log.scrollTop, end(), 'the chat did not open at its end');
  data = answer({ v: 'v2', turns: [...turnsFrom(0, 14), going(14, 'first words', 'more words')] });
  const atEnd = await look(page);
  assert.equal(page.log.scrollTop, end(), 'the reader at the end was left over it');
  assert.deepEqual(glides(atEnd).map((a) => a.frames[0].transform)[0], `translateY(${BLOCK_H}px)`, 'the words over what came in jumped up instead of gliding (reader at the end)');
  // the reader goes up to read turn 7
  page.log.scrollTop = turnEls(page)[7].getBoundingClientRect().top + page.log.scrollTop + 40;
  const read = () => turnEls(page).find((t) => t.getBoundingClientRect().bottom > 0);
  const before = { at: read().dataset.at, top: read().getBoundingClientRect().top };
  data = answer({ v: 'v3', turns: [...turnsFrom(1, 13), turn(14, 'first words', 'more words'), going(15, 'a new turn')] });
  const top = page.log.scrollTop;
  const up = await look(page);
  assert.notEqual(page.log.scrollTop, top, 'the oldest turn falling off the top did not move the scroll — nothing here to slide');
  assert.deepEqual({ at: read().dataset.at, top: read().getBoundingClientRect().top }, before, 'the turn the reader read moved');
  assert.deepEqual(glides(up).map((a) => a.frames[0].transform), [], 'the chat slid under a reader who had scrolled up');
});

test('after a slow `same` answer the stream and the lit chat\'s own look wait out the rest', async () => {
  let took = 100; // how long the board takes to answer: the clock moves by as much while it is asked
  let clock = 5_000_000;
  class Clock extends Date { static now() { return clock; } }
  const page = chatPage((n) => {
    clock += took;
    return n === 1 ? answer({ v: 'v1', working: true, send: true, state: 'busy' }) : { same: true, v: 'v1' };
  }, { clock: Clock });
  await settle();
  assert.equal(page.asked, 1);
  // the person asks (at once), and the board takes 3 s to say nothing changed
  took = 3000;
  page.timers.length = 0;
  await page.chat.refresh();
  await settle();
  assert.equal(page.asked, 2);
  const lit = page.timers.filter((t) => t.ms === 5000);
  assert.equal(lit.length, 1, 'the lit chat does not look again after a `same` answer');
  page.chat.refreshLive();
  await settle();
  assert.equal(page.asked, 2, 'an event right after a slow `same` answer asked the chat at once');
  assert.ok(page.timers.some((t) => t.ms === 6000), 'the event is not put after the rest of the slow `same` answer');
  // the lit chat's own look again, 5 s on, still falls inside the 6 s rest
  clock += 5000;
  page.timers.length = 0;
  lit[0].fn();
  await settle();
  assert.equal(page.asked, 2, 'the lit chat\'s own look after a `same` answer went past the rest');
});

// (fill: forwards, height 0) is cancelled, or it held the light invisible while Claude worked
test('the light that comes back while it folds away shows: its fold-out is cancelled', async () => {
  let data = answer({ v: 'v1', working: true });
  const page = chatPage(() => data);
  await settle();
  const live = page.log.parentNode.querySelector('.chat-live') || page.doc.root.querySelector('.chat-live');
  assert.ok(live.innerHTML.includes('chat-working'), 'no light');
  data = answer({ v: 'v2', working: false });
  await look(page);
  const out = page.doc.animations.filter((a) => a.el === live && a.opts.fill === 'forwards');
  assert.equal(out.length, 1, 'the light did not fold away');
  data = answer({ v: 'v3', working: true });
  await look(page);
  assert.ok(live.innerHTML.includes('chat-working'), 'the light did not come back');
  assert.ok(out[0].cancelled, 'the fold-out still holds the light that came back');
});
