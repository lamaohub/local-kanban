// contextMeter (usage-rules.js). test/claude-usage.test.js checks the leaf; this checks what ⋯ shows as Claude answers:
// - ⋯ open on its own list follows the size of the conversation: the meter comes in an open menu that had none (the
//   line, after /compact;
// - its words are in the board's Russian dictionary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Element, miniDocument } from './mini-dom.js';
import { freshBlocks, glideBy, liveChanged } from '../public/js/chat-motion-rules.js';
import { intoField, leftoverWords } from '../public/js/ask-rules.js';
import { otherBoardLine } from '../public/js/term-owner-rules.js';
import { paceStep, paceWords, stalled } from '../public/js/pace-rules.js';
import { contextMeter, tokensPhrase } from '../public/js/usage-rules.js';

const settle = () => new Promise((r) => setImmediate(r));
const F = { num: (n, d) => Number(n).toFixed(d), tr: (s) => s, plural: (n, one, many) => (n === 1 ? one : many), esc: (s) => String(s), date: (s) => s, gap: '' };

function chatPage(answer) {
  const doc = miniDocument();
  const page = { doc, asked: 0 };
  doc.height = () => 0;
  doc.rect = () => ({ top: 0, height: 0 });
  const src = ['look-pace.js', 'chat.js'].map((f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8')
    .replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '')).join('\n');
  const noop = () => {};
  const ctx = {
    Element, document: doc, URLSearchParams, structuredClone,
    matchMedia: (q) => ({ matches: q.includes('reduced-motion') }), // no motion: the menu is there at once
    setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop,
    freshBlocks, glideBy, liveChanged, intoField, leftoverWords, otherBoardLine, paceStep, paceWords, stalled,
    api: async () => { page.asked++; return structuredClone(await answer(page.asked)); },
    esc: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), tr: (s) => s, ic: () => '', seg: (s) => s,
    plural: (n, a, b) => (n === 1 ? a : b), refusalLine: () => '', wireTermImages: noop, chatText: (s) => String(s),
    questionAsk: () => null, askBlock: () => null, renderAsks: noop, isSending: () => false, plainLabel: (x) => String(x),
    SHORT_MONTHS: [], matchKey: () => false, modelLabel: () => '', sameModel: () => false, MODELS: [], NARROW: '(max-width: 700px)',
    drawerIsFull: () => false, setDrawerFull: noop, openDrawerFull: noop, setClaudeView: noop, pushLayer: noop, popLayer: noop,
    styledConfirm: async () => false, copyText: async () => true, buildSelect: noop, contextMeter, tokensPhrase, usageFmt: F,
  };
  vm.runInNewContext(`${src}\nthis.mountChat = mountChat;`, ctx);
  const box = doc.createElement('div');
  doc.root.appendChild(box);
  page.chat = ctx.mountChat(box, { key: 'M-1' });
  page.menu = box.querySelector('.chat-menu');
  page.more = box.querySelector('.chat-more');
  page.box = box;
  return page;
}

const SID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const turn = { at: '2026-12-06T10:00:00Z', user: 'go', open: false, ms: 3000, items: [{ kind: 'text', text: 'done' }] };
const answer = (v, context) => ({ session: SID, sessions: [{ session_id: SID, last_seen: 'x' }], turns: [turn], earlier_n: 0, queue: [], send: true, state: 'idle', working: false, v, context });
const meter = (page) => page.menu.querySelectorAll('.chat-ctx');
const first = (page) => page.menu.firstElementChild;

test('CK-1117: ⋯ open on its own list follows the context window — it comes, changes and goes with /compact', async () => {
  let data = answer('v1', null); // a new session: nothing measured yet
  const page = chatPage(() => data);
  await page.chat.flight;
  await settle();
  assert.ok(page.more, 'the chat has no ⋯');
  page.more.onclick();
  assert.ok(!page.menu.classList.contains('hidden'), '⋯ did not open');
  assert.equal(meter(page).length, 0, 'a meter before anything was measured');
  assert.ok(first(page).classList.contains('chat-mh'), 'the list does not start with its head');

  data = answer('v2', { tokens: 200_000, window: 1_000_000 });
  await page.chat.refresh();
  await settle();
  assert.equal(meter(page).length, 1, 'the open menu did not get the meter of the first answer');
  assert.ok(first(page).classList.contains('chat-ctx'), 'the meter is not on top of ⋯');
  assert.ok(first(page).nextElementSibling.classList.contains('chat-msep'), 'no line under the meter');
  assert.match(meter(page)[0].textContent, /20%.*200k of 1M tokens/s);

  data = answer('v3', { tokens: 500_000, window: 1_000_000 });
  await page.chat.refresh();
  await settle();
  assert.equal(meter(page).length, 1, 'the next answer added a second meter instead of changing the one there');
  assert.match(meter(page)[0].textContent, /50%.*500k of 1M tokens/s, 'the open menu kept the old size');
  assert.equal(page.menu.querySelectorAll('.chat-msep').length, page.menu.querySelectorAll('.chat-mh').length, 'a line too many');
  page.more.onclick(); // closed
  page.more.onclick(); // and opened again: ⋯ draws the meter itself
  assert.ok(!page.menu.classList.contains('hidden'), '⋯ did not open again');
  assert.equal(meter(page).length, 1, '⋯ opened again has no meter');
  assert.match(meter(page)[0].textContent, /50%.*500k of 1M tokens/s);

  page.menu.querySelector('[data-act="models"]').onclick(); // ⋯ → Model: a list of its own, with «back»
  assert.ok(page.menu.querySelector('.chat-mi-back'), 'Model did not open its list');
  data = answer('v3b', { tokens: 600_000, window: 1_000_000 });
  await page.chat.refresh();
  await settle();
  assert.equal(meter(page).length, 0, 'an answer put the meter into the list of models');
  page.menu.querySelector('.chat-mi-back').onclick(); // back to ⋯
  assert.match(meter(page)[0]?.textContent || '', /60%/, 'back in ⋯ the meter is not the newest');

  page.box.querySelector('.chat-model').onclick(); // the model chip: its own list, no «back» row, ⋯ not the anchor
  assert.ok(!page.menu.classList.contains('hidden') && !page.menu.querySelector('.chat-mi-back'), 'the chip did not open its list');
  data = answer('v3c', { tokens: 650_000, window: 1_000_000 });
  await page.chat.refresh();
  await settle();
  assert.equal(meter(page).length, 0, 'an answer put the meter into the model chip\'s list');
  page.more.onclick(); // ⋯ again

  data = answer('v4', null); // /compact: nothing to say until the next answer
  await page.chat.refresh();
  await settle();
  assert.equal(meter(page).length, 0, '/compact left the old size in the open menu');
  assert.ok(first(page).classList.contains('chat-mh'), 'the meter went, its line stayed');
  page.chat.destroy?.();
});

test('CK-1117: the words of the meter are in the board\'s Russian dictionary', () => {
  const chat = readFileSync(new URL('../public/js/chat.js', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const body = chat.slice(chat.indexOf('function contextHTML'), chat.indexOf('function moreHTML'));
  const words = [...body.matchAll(/tr\('((?:\\'|[^'])+)'\)/g)].map((m) => m[1]);
  assert.ok(words.length >= 2, 'the meter says nothing through tr()');
  for (const w of words) assert.ok(core.includes(`'${w}': '`), `«${w.replace(/\\'/g, "'")}» has no Russian`);
});
