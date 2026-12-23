// board's tmux (`capture-pane -e`), the status rows under the field and the session's name on its rule included.
// Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearKeys, inField, promptBox, tallBox, undim } from '../src/prompt-box.js';

const SCREEN = [
  '❯ an earlier message in the conversation',
  '',
  '\x1b[38;5;244m─────────────────────────────────── GLA-328 ─',
  '\x1b[39m❯ ',
  '\x1b[38;5;244m─────────────────────────────────────────────',
  '\x1b[39m  \x1b[33m⬆ /gsd-update\x1b[38;5;246m │ \x1b[2mOpus 5.5 (1M context)\x1b[0m\x1b[38;5;246m │ \x1b[2m…\x1b[0m',
  '  \x1b[38;5;220m⏵⏵ auto mode on\x1b[38;5;246m (shift+tab to cycle)\x1b[39m',
  '',
  '  ⏺ main',
  '  ◯ general-purpose 26m 42s · ↓ 278.8k tokens',
];
const rows = (s) => s.map(undim);

test('an empty field is empty, whatever stands under it; the conversation\'s ❯ is not the field', () => {
  assert.deepEqual(promptBox(rows(SCREEN)), { text: '', rows: 1 });
});

test('the words of the field, over several rows; faint text (a suggestion, a placeholder) is not typed', () => {
  const typed = [...SCREEN.slice(0, 3), '❯ fix the flaky', '  test please', ...SCREEN.slice(4)];
  assert.deepEqual(promptBox(rows(typed)), { text: 'fix the flaky\ntest please', rows: 2 });
  const faint = [...SCREEN.slice(0, 3), '\x1b[39m❯ \x1b[2mTry "refactor <filepath>"\x1b[0m', ...SCREEN.slice(4)];
  assert.equal(promptBox(rows(faint)).text, '');
  // the numbers of a colour are not its faintness: 38;2;… is a colour, not "2"
  assert.equal(undim('\x1b[38;2;2;2;2mkept\x1b[0m'), 'kept');
});

test('a question in the field\'s place, or a field running past the bottom — no field', () => {
  assert.equal(promptBox(rows(['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'])), null);
  assert.equal(promptBox(rows(SCREEN.slice(0, 4))), null);
});

test('the words are in the field however the screen wraps them; a folded paste and pictures count', () => {
  assert.equal(inField('fix the\nflaky test', 'fix the flaky test'), true);
  assert.equal(inField('fix the', 'fix the flaky test'), false);
  const long = 'x'.repeat(30) + 'y'.repeat(200) + 'z'.repeat(30);
  assert.equal(inField(`${'x'.repeat(30)}…${'z'.repeat(30)}`, long), true, 'a long message is known by its two ends');
  assert.equal(inField('[Pasted text #1 +30 lines]', 'a\n'.repeat(30)), true);
  assert.equal(inField('[Image #1] look', 'look', ['/d/a.png']), true);
  assert.equal(inField('/d/a.png look', 'look', ['/d/a.png']), true, 'a picture Claude Code may not read stays its path');
  assert.equal(inField('look', 'look', ['/d/a.png']), false);
  assert.equal(inField('', '', ['/d/a.png']), false);
});

// two-digit numbers put the space inside "[Image #19]" at a row's end — the field held every picture and every word.
test('a picture mark and a folded paste are counted however a row break cuts them', () => {
  const rule = '─'.repeat(72);
  const field = [`${rule.slice(0, 64)} KOR-1 ─`, '❯ [Image #14] [Image #15] [Image #16] [Image #17] [Image #18] [Image',
    '  #19] [Image #20]Not enough, I think. Let lunch and dinner be of several', '  dishes.', '', '  Here are sample dishes.',
    '  And let one refuse porridge, soups, pumpkin and so on', rule, '  ⏵⏵ auto mode on · 1 shell · ↓ to manage'];
  const box = promptBox(rows(field));
  const text = 'Not enough, I think. Let lunch and dinner be of several dishes.\n\n\nHere are sample dishes.\nAnd let one refuse porridge, soups, pumpkin and so on';
  const images = Array.from({ length: 7 }, (_, i) => `/data/attachments/7728/${2700 + i}.png`);
  assert.equal(inField(box.text, text, images), true, 'seven pictures, one cut in two by the row break');
  assert.equal(inField(box.text, text, [...images, '/data/attachments/7728/2799.png']), false, 'an eighth is not there');
  assert.equal(inField('[Pasted\ntext #3 +12 lines]', 'a\n'.repeat(12)), true, 'a folded paste cut at its space');
});

test('the keys that empty the field reach every row of it, from anywhere', () => {
  const keys = clearKeys(3);
  assert.equal(keys.filter((k) => k === 'C-k').length, 14);
  assert.equal(keys.filter((k) => k === 'C-u').length, 14);
  assert.equal(keys.indexOf('C-u'), 14, 'the cut to the end goes first');
});

// between, grew it over the window's top — the window held only its bottom rows, the rule and the status rows.
test('a field taller than the window is read with the history over it, and only one ending in the window', () => {
  const field = ['\x1b[38;5;244m────────────────────────────── IB-475 ─', '\x1b[39m❯\u00a0',
    ...Array(12).fill(''), '  later finish it, pause', ...Array(39).fill(''), '  go on', '', '  how do I find out'];
  const under = ['\x1b[38;5;244m──────────────────────────────────────', '\x1b[39m  \x1b[33m⬆ /gsd-update\x1b[38;5;246m │ \x1b[2mOpus 5.5\x1b[0m',
    '  \x1b[38;5;220m⏵⏵ auto mode on\x1b[39m', '          \x1b[38;5;246mnew task? /clear to save 114.7k tokens\x1b[39m', '', ''];
  const all = rows(['⏺ The words of Claude', '', ...field, ...under]);
  const shown = 40;
  assert.equal(promptBox(all.slice(-shown)), null, 'the window alone has no field');
  const box = tallBox(all, shown);
  assert.equal(box.rows, field.length - 1);
  assert.match(box.text, /^later finish it, pause\n+go on\n\nhow do I find out$/);
  // the whole field in the window — promptBox reads it, tallBox leaves it to it; an old field all in the history
  assert.equal(tallBox(rows([...SCREEN]), SCREEN.length), null);
  const gone = rows([...SCREEN.slice(0, 5), ...Array(30).fill('  ⏺ later words')]);
  assert.equal(tallBox(gone, 30), null);
});

// A row of "─" in the words themselves (a piece of a table or of a program's output) was taken for the field's bottom: the
// field held only the first row, the words "never showed", and the chat refused them `not-typed`. The field's rules start
// at the first column; the rows of typed words are indented by two spaces (the shape of the audit's stand-in screen).
test('a row of rules in the typed words is not the bottom of the field', () => {
  const R = '\x1b[38;5;244m' + '─'.repeat(45) + '\x1b[39m';
  const typed = ['⏺ Done.', '', R, '❯ Here is the output:', '  ────────────', '  why does the test fail?', R, '  auto mode on'];
  const box = promptBox(rows(typed));
  assert.deepEqual(box, { text: 'Here is the output:\n────────────\nwhy does the test fail?', rows: 3 });
  assert.equal(inField(box.text, 'Here is the output:\n────────────\nwhy does the test fail?'), true);
  // nor a "❯" typed right under such a row: it is not a field of its own
  const twice = ['⏺ Done.', '', R, '❯ a list', '  ────────────', '  ❯ picked', R, '  auto mode on'];
  assert.equal(promptBox(rows(twice)).text, 'a list\n────────────\n❯ picked');
});

test('«[Image #3]» written by the person is words, not a picture that arrived (CK-1132)', () => {
  assert.equal(inField('look at [Image #3] again', 'look at [Image #3] again', ['/d/a.png']), false, 'sent before its picture was in the field');
  assert.equal(inField('[Image #4] look at [Image #3] again', 'look at [Image #3] again', ['/d/a.png']), true);
  assert.equal(inField('[Image #4] [Pasted text #1 +30 lines]', 'long words with [Image #3] in them', ['/d/a.png']), true, 'words folded into a paste are not on the screen');
});
