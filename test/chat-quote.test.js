// public/js/chat-quote.js (its imports stood in for) on a stand-in of the page's selection; the real mountChat of chat.js
// for the wiring. What a selection looks like in a browser — where the cloud stands, the words kept selected through a
// repaint — was checked in Chromium and WebKit; here are the rules and the order of things.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8').replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
function load(more = {}) {
  const ctx = { ic: () => '', tr: (s) => `ru:${s}`, setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {}, Date, Math, ...more };
  vm.runInNewContext(`${code('chat-quote.js')}\nObject.assign(this, { asQuote, withQuote, cloudSpot, keepSelection, nearest, wireQuotes });`, ctx);
  return ctx;
}
const plain = (x) => JSON.parse(JSON.stringify(x)); // an object of another realm

test('selected words become a Markdown quote, a line under its own «>»', () => {
  const { asQuote } = load();
  assert.equal(asQuote('one line'), '> one line');
  assert.equal(asQuote('\n\nfirst  \r\nsecond\n\n\nthird\n'), '> first\n> second\n>\n> third');
  assert.equal(asQuote('  \n '), '');
});

test('the quote goes after what is typed, with an empty line under it for the answer', () => {
  const { withQuote } = load();
  assert.equal(withQuote('', '> a'), '> a\n\n');
  assert.equal(withQuote('typed \n', '> a'), 'typed\n\n> a\n\n');
  assert.equal(withQuote('typed ', ''), 'typed ', 'nothing quoted changed the field');
});

test('the cloud stands over the end of the first line, under the last one when there is no room or on a phone', () => {
  const { cloudSpot } = load();
  const size = { w: 110, h: 30 };
  const win = { w: 1000, h: 800 };
  const first = { top: 300, bottom: 318, right: 600 };
  const last = { top: 340, bottom: 358, right: 420 };
  const over = cloudSpot({ first, last, size, win });
  assert.equal(over.under, false);
  assert.ok(over.top + size.h < first.top && over.top + size.h > first.top - 12, 'not right over the line');
  assert.ok(over.left < 600 && over.left + size.w >= 600, 'not at the end of the line');
  assert.equal(cloudSpot({ first: { ...first, top: 20, bottom: 38 }, last, size, win }).under, true, 'cut off by the top of the window');
  assert.equal(cloudSpot({ first: null, last, size, win }).under, true, 'the first line is out of sight');
  assert.equal(cloudSpot({ first, last, size, win, touch: true }).under, true, 'under the phone\'s own menu');
  assert.equal(cloudSpot({ first: null, last: null, size, win }), null);
  const edge = cloudSpot({ first: { ...first, right: 996 }, last, size, win });
  assert.ok(edge.left + size.w <= 992, 'past the window\'s edge');
  assert.ok(cloudSpot({ first: { ...first, right: 30 }, last, size, win }).left >= 8);
});

test('the words selected are found again nearest to where they stood', () => {
  const { nearest } = load();
  assert.equal(nearest('yes no yes no yes', 'yes', 8), 7);
  assert.equal(nearest('yes no yes no yes', 'yes', 15), 14);
  assert.equal(nearest('yes', 'no', 0), -1);
  assert.equal(nearest('yes', '', 0), -1);
});

/** A page with one chat; `select(words, {inside})` — the person selects, `fire` — an event of the page. */
function page() {
  const on = {};
  const listen = (type, fn) => { (on[type] ||= []).push(fn); };
  const cls = new Set();
  const cloudOn = {};
  let words = '';
  let inside = true;
  const log = { name: 'log', nodeType: 1, childNodes: [], contains: (n) => n?.nodeType === 3 || n === log };
  const text = { nodeType: 3, data: 'the words of Claude', parentElement: log };
  const line = { top: 300, bottom: 318, left: 100, right: 300, width: 200, height: 18 };
  const range = () => ({ startContainer: text, endContainer: text, startOffset: 0, endOffset: 5, commonAncestorContainer: text, cloneRange: range, setStart() {}, setEnd() {}, getClientRects: () => [line], toString: () => words });
  const sel = { get rangeCount() { return words ? 1 : 0; }, get isCollapsed() { return !words; }, getRangeAt: range, toString: () => words, removeAllRanges() { words = ''; } };
  const cloud = {
    style: { setProperty() {} }, offsetWidth: 110, offsetHeight: 30, lastElementChild: {}, contains: (n) => n === cloud, getBoundingClientRect: () => ({}),
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, v) => (v ? cls.add(c) : cls.delete(c)) },
    addEventListener: (type, fn) => { cloudOn[type] = fn; },
  };
  const doc = {
    addEventListener: listen, createElement: () => cloud, createRange: range, getSelection: () => sel, elementFromPoint: () => log, body: { append() {} },
    defaultView: { addEventListener() {}, innerWidth: 1000, innerHeight: 800, requestAnimationFrame: (f) => { f(); return 0; } },
  };
  const quoted = [];
  const chat = { log, quote: (q) => quoted.push(q) };
  const { wireQuotes } = load();
  wireQuotes((el) => (inside && el === log ? chat : null), doc);
  const fire = (type, e = {}) => { for (const fn of on[type] || []) fn({ target: log, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; }, ...e }); };
  return { fire, cloud, cloudOn, quoted, shown: () => cls.has('on'), select: (w, o = {}) => { words = w; inside = o.inside ?? true; }, words: () => words };
}

test('the cloud comes when the mouse lets go, not while it selects, and a click quotes and lets the selection go', () => {
  const p = page();
  p.fire('pointerdown', { pointerType: 'mouse', button: 0 });
  p.select('the words');
  p.fire('selectionchange');
  assert.equal(p.shown(), false, 'the cloud stood under the mouse that still selects');
  p.fire('pointerup');
  assert.equal(p.shown(), true);
  assert.equal(p.cloud.lastElementChild.textContent, 'ru:Quote', 'the word is not translated');
  p.cloudOn.click();
  assert.deepEqual(plain(p.quoted), ['> the words']);
  assert.equal(p.shown(), false);
  assert.equal(p.words(), '');
});

test('a touch that drops the selection before the click still quotes the words', () => {
  const p = page();
  p.select('the words');
  p.fire('selectionchange');
  p.cloudOn.pointerdown();
  p.select('');
  p.fire('selectionchange');
  p.cloudOn.click();
  assert.deepEqual(plain(p.quoted), ['> the words']);
});

test('no cloud over words outside a chat that takes messages; it goes with the selection', () => {
  const p = page();
  p.select('a title', { inside: false });
  p.fire('selectionchange');
  assert.equal(p.shown(), false);
  p.select('the words');
  p.fire('selectionchange');
  assert.equal(p.shown(), true);
  p.select('');
  p.fire('selectionchange');
  assert.equal(p.shown(), false);
});

test('Esc takes the cloud away and goes no further; without a cloud Esc is the page\'s', () => {
  const p = page();
  let stopped = 0;
  const esc = () => p.fire('keydown', { key: 'Escape', stopImmediatePropagation: () => { stopped += 1; } });
  esc();
  assert.equal(stopped, 0);
  p.select('the words');
  p.fire('selectionchange');
  esc();
  assert.equal(stopped, 1);
  assert.equal(p.shown(), false);
});

test('chat.js: only a chat on screen that takes messages can be quoted, and the selection is kept around the repaint', () => {
  const src = readFileSync(new URL('../public/js/chat.js', import.meta.url), 'utf8');
  const fn = /export (function quoteChat\(el\) \{[\s\S]*?\n\})/.exec(src)?.[1];
  assert.ok(fn, 'quoteChat() of chat.js is not where it was');
  const log = {};
  const el = { closest: (q) => (q === '.chat-log' ? log : null) };
  const ask = (c) => vm.runInNewContext(`${fn}\nquoteChat(el)`, { el, mounted: new Set([{ log: {} }, c]) });
  const ok = { log, shown: true, data: { send: true } };
  assert.equal(ask(ok), ok);
  assert.equal(ask({ ...ok, data: { send: false } }), null, 'a chat only read here has no field');
  assert.equal(ask({ ...ok, data: null }), null);
  assert.equal(ask({ ...ok, shown: false }), null);
  const paint = /\n {2}function paint\(\) \{[\s\S]*?\n {2}\}\n/.exec(src)[0];
  const keep = paint.indexOf('keepSelection(log)');
  const drawn = paint.lastIndexOf('log.innerHTML = ');
  assert.ok(keep > 0 && keep < paint.indexOf('if (!d.session)'), 'the selection is read after the chat is drawn anew');
  assert.ok(paint.indexOf('reselect?.()') > drawn, 'the selection is put back before the chat is drawn');
});

/** A chat of turns `[at, words]`, drawn anew by `draw`, and the selection of the page over it. */
function chatPage() {
  let nodes = [];
  const all = () => nodes.map((n) => n.data).join('');
  const startOf = (x) => { let at = 0; for (const n of nodes) { if (n === x || n.parentElement === x) return at; at += n.data.length; } return 0; };
  const log = { nodeType: 1, contains: (n) => nodes.includes(n), get textContent() { return all(); }, querySelectorAll: () => nodes.map((n) => n.parentElement) };
  const draw = (turns) => {
    nodes = turns.map(([at, data]) => { const turn = { nodeType: 1, dataset: { at }, closest: () => turn }; return { nodeType: 3, data, parentElement: turn }; });
  };
  const sel = {
    rangeCount: 1, put: null,
    get isCollapsed() { return !nodes.includes(this.anchorNode); }, // the page drops a selection whose words it draws over
    getRangeAt() { return this.range; },
    setBaseAndExtent(a, ao, f, fo) { this.put = [a.parentElement.dataset.at, ao, f.parentElement.dataset.at, fo]; },
  };
  const doc = {
    getSelection: () => sel,
    createRange: () => { let from; let to; return { setStart(n, o) { from = startOf(n) + o; }, setEnd(n, o) { to = startOf(n) + o; }, toString: () => all().slice(from, to) }; },
    createTreeWalker: () => { let i = 0; return { nextNode: () => nodes[i++] || null }; },
  };
  /** `words` of the turn `n` selected; `back` — from their end up. */
  const select = (n, words, back = false) => {
    const node = nodes[n];
    const a = node.data.indexOf(words);
    const b = a + words.length;
    sel.range = { startContainer: node, startOffset: a, endContainer: node, endOffset: b, toString: () => words };
    [sel.anchorNode, sel.anchorOffset] = [node, back ? b : a];
  };
  return { log, doc, sel, draw, select, keep: () => load().keepSelection(log, doc) };
}

test('a chat drawn anew keeps the selected words selected: in their own turn, in the direction they were selected', () => {
  for (const [back, want] of [[false, ['2', 4, '2', 13]], [true, ['2', 13, '2', 4]]]) {
    const p = chatPage();
    p.draw([['1', 'the same words. '], ['2', 'And the same words again.']]);
    p.select(1, 'the same ', back);
    const reselect = p.keep();
    p.draw([['0', 'A step came above. '], ['1', 'the same words. '], ['2', 'And the same words again.']]);
    reselect();
    assert.deepEqual(plain(p.sel.put), want, back ? 'a selection made from its end up was turned round' : 'other words, or none, were selected');
  }
});

test('the turn of the selected words is gone: nothing else is selected in their place', () => {
  const p = chatPage();
  p.draw([['1', 'the same words. '], ['2', 'And the same words again.']]);
  p.select(1, 'the same ');
  const reselect = p.keep();
  p.draw([['1', 'the same words. ']]);
  reselect();
  assert.equal(p.sel.put, null, 'the same words of another turn were selected');
});
