// the last 16 rows (they cut its question and first options off) and the keys 1 2 3. The screens here keep the layout of
// one captured from Claude Code 2.1.309 at the 45 columns of a card (an AskUserQuestion of three questions, the first
// tab open), with English words in place of the owner's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenQuestion, wholeChoice } from '../src/question-screen.js';

const RULE = '─'.repeat(45);
const ASKED = [
  '⏺ Bash(do something in the background)',
  '  ⎿  Running in the background',
  RULE,
  '←  ☐ Steps  ☐ Wizard  ☐ Phone  ✔ Submit  →',
  '',
  '│ CK-763 "the steps are pressed — nothing is',
  '│ seen, one has to scroll". As I read it: "N',
  '│ steps" stands at the bottom. What to do?',
  '',
  '❯ 1. Open the steps in view right away ',
  '     (Recommended)',
  '     opened "N steps" at the bottom edge — the',
  '     chat scrolls so the steps are on screen',
  '  2. Last steps always seen',
  '     while Claude works, the last 2–3 steps',
  '     show under "N steps"',
  '  3. Both',
  '     both of the above',
  '  4. Type something.',
  RULE,
  '  5. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate',
  '· Esc to cancel',
  '───────────────────────────────── CK-770 +2 ─',
  '',
  '',
].join('\n');

test('a question of Claude Code: its tabs, its whole text, every option with its description', () => {
  const q = screenQuestion(ASKED);
  assert.deepEqual(q.tabs, [{ label: 'Steps', done: false }, { label: 'Wizard', done: false }, { label: 'Phone', done: false }, { label: 'Submit', done: true }]);
  assert.equal(q.text, 'CK-763 "the steps are pressed — nothing is seen, one has to scroll". As I read it: "N steps" stands at the bottom. What to do?',
    'the rows the terminal wrapped are not put back into one paragraph');
  assert.deepEqual(q.options.map((o) => [o.n, o.label, o.cursor]), [
    [1, 'Open the steps in view right away (Recommended)', true],
    [2, 'Last steps always seen', false],
    [3, 'Both', false],
    [4, 'Type something.', false],
    [5, 'Chat about this', false],
  ], 'a wrapped label was taken for its description, or the reverse');
  assert.equal(q.options[0].note, 'opened "N steps" at the bottom edge — the chat scrolls so the steps are on screen');
  assert.equal(q.options[1].note, 'while Claude works, the last 2–3 steps show under "N steps"');
  assert.equal(q.options[3].other, true, '«Type something» is not the answer of one\'s own');
  assert.equal(q.options[4].other, undefined);
  assert.equal(q.multi, false);
});

test('a permission Claude Code asks in its terminal is a choice too — the command over it is its text', () => {
  const screen = [
    'Claude wants to clean up.',
    RULE,
    ' Bash command',
    '',
    '   rm -rf build',
    '   Remove the build folder',
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    "   2. Yes, and don't ask again for rm",
    '      commands in /tmp/xyz/project',
    '   3. No, and tell Claude what to do',
    '      differently (esc)',
    '',
    ' Esc to cancel · Tab to amend',
  ].join('\n');
  const q = screenQuestion(screen);
  assert.deepEqual(q.tabs, []);
  assert.equal(q.text, 'Bash command\n\nrm -rf build\nRemove the build folder\n\nDo you want to proceed?');
  assert.deepEqual(q.options.map((o) => o.label), ['Yes', "Yes, and don't ask again for rm commands in /tmp/xyz/project", 'No, and tell Claude what to do differently (esc)']);
  assert.ok(q.options.every((o) => !o.note));
});

test('several answers: the box of each option says whether it is ticked', () => {
  const screen = [RULE, '│ Which permissions?', '', '❯ 1. [ ] Notifications', '     a line under it', '  2. [✔] Full Disk Access', '  3. [ ] Type something.', '', 'Enter to select · Esc to cancel'].join('\n');
  const q = screenQuestion(screen);
  assert.equal(q.multi, true);
  assert.deepEqual(q.options.map((o) => [o.label, o.checked]), [['Notifications', false], ['Full Disk Access', true], ['Type something.', false]]);
  assert.equal(q.options[2].other, true);
});

test('not a choice: no footer, or a numbered list of Claude\'s own words over its input box', () => {
  assert.equal(screenQuestion(''), null);
  assert.equal(screenQuestion(null), null);
  const words = ['⏺ Done:', '  1. Fixed the test', '  2. Wrote the note', '', RULE, '❯ ', RULE, '  ? for shortcuts'].join('\n');
  assert.equal(screenQuestion(words), null);
  assert.equal(screenQuestion(['Esc to cancel'].join('\n')), null, 'a footer with no options over it');
});

test('no rule over the dialog (scrolled off): only the block right over the options is its text', () => {
  const screen = ['an old line of the conversation', '', '│ Pick one?', '', '❯ 1. A', '  2. B', '', 'Enter to select · Esc to cancel'].join('\n');
  const q = screenQuestion(screen);
  assert.equal(q.text, 'Pick one?');
  assert.deepEqual(q.options.map((o) => o.label), ['A', 'B']);
});

// captures the screen with its attributes, and the faint rows are the description.
test('a faint row under an option is its description, however near the edge the label ends', () => {
  const dim = (s) => `\x1b[2m${s}\x1b[22m`;
  const screen = [RULE, '│ Как открывать воронки на телефоне?', '',
    `\x1b[36m❯\x1b[39m ${dim('1.')} \x1b[36mОставить как есть (Recommended)\x1b[39m`,
    `     ${dim('Карточка открывает «Инструменты» —')}`, `     ${dim('список воронок.')}`,
    `  ${dim('2.')} Открывать общий экран с плитками и`, '     состоянием каждой',
    `     ${dim('как на втором скрине')}`,
    `  ${dim('3.')} Type something.`, '', 'Enter to select · ↑/↓ to navigate · Esc to', 'cancel'].join('\n');
  const q = screenQuestion(screen);
  assert.deepEqual(q.options.map((o) => [o.label, o.note]), [
    ['Оставить как есть (Recommended)', 'Карточка открывает «Инструменты» — список воронок.'],
    ['Открывать общий экран с плитками и состоянием каждой', 'как на втором скрине'],
    ['Type something.', ''],
  ], 'a description taken for the label it follows, or a wrapped label for a description');
  assert.equal(q.text, 'Как открывать воронки на телефоне?', 'the escapes of the screen went into the words');
  // a permission: the command and its faint description are two lines, not one wrapped
  const perm = screenQuestion([RULE, ' Bash command', '', '   rm -rf build && npm run build -- --prod', `   ${dim('Remove the build folder')}`, '',
    ' Do you want to proceed?', ` \x1b[36m❯\x1b[39m ${dim('1.')} Yes`, `   ${dim('2.')} No`, '', ' Esc to cancel'].join('\n'));
  assert.equal(perm.text, 'Bash command\n\nrm -rf build && npm run build -- --prod\nRemove the build folder\n\nDo you want to proceed?');
  // no attributes on the screen (a capture without them): the width decides, as before
  assert.equal(screenQuestion(ASKED).options[0].note, 'opened "N steps" at the bottom edge — the chat scrolls so the steps are on screen');
});

// Claude Code wraps a little short of the window's edge (WRAP_SLACK): «— the» went to the next row at 42 of 45. Breaking
// the slack left the suite green
test('a row Claude Code wrapped a little short of the edge is one line of the question', () => {
  const screen = [RULE, '│ The steps of a turn are pressed and the', '│ log has to be scrolled to see them', '', '❯ 1. A', '  2. B', '', 'Enter to select · Esc to cancel'].join('\n');
  assert.equal(screenQuestion(screen).text, 'The steps of a turn are pressed and the log has to be scrolled to see them');
});

// captured live — the layout is its own, the words of a card's 45 columns
const DIM = (s) => `\x1b[2m${s}\x1b[22m`;
const PLAN = [
  '⏺ The plan is in the plan file.',
  RULE,
  ' Ready to code?',
  '',
  ' Here is Claude\'s plan:',
  '  1. Read the screen with its history',
  '  2. Take the plan without a footer',
  '',
  RULE,
  DIM(' Claude has written up a plan and is ready'),
  DIM(' to execute. Would you like to proceed?'),
  '',
  ' ❯ 1. Yes, and switch to \x1b[1mauto (no routine\x1b[22m',
  '      \x1b[1mprompts; a reviewer model screens\x1b[22m',
  '      \x1b[1mactions)\x1b[22m for this session',
  '   2. Yes, manually approve edits',
  '   3. No, keep planning',
  DIM('      shift+tab to approve with this feedback'),
  '',
  DIM(' ctrl+g to edit in Vim · ~/.claude/plans/a.md'),
  '',
].join('\n');

test('the approval of a plan has no footer — still a choice: its question, its options, «keep planning» takes words', () => {
  const q = screenQuestion(PLAN);
  assert.ok(q, 'the approval of a plan is not read — the chat shows the cut tail of the screen');
  assert.equal(q.text, 'Claude has written up a plan and is ready to execute. Would you like to proceed?');
  assert.deepEqual(q.options.map((o) => [o.n, o.label, o.cursor]), [
    [1, 'Yes, and switch to auto (no routine prompts; a reviewer model screens actions) for this session', true],
    [2, 'Yes, manually approve edits', false],
    [3, 'No, keep planning', false],
  ]);
  assert.equal(q.options[2].note, 'shift+tab to approve with this feedback');
  assert.equal(q.options[2].other, true, 'the words of «keep planning» have no field');
  assert.equal(q.options[0].other, undefined);
});

test('without a footer only a list under ❯ at the very bottom is a choice — not the input box, not Claude\'s own list', () => {
  const typed = ['⏺ Done.', '', RULE, '❯ 1. what I type in the box', RULE, '  ⏵⏵ auto mode on', ''].join('\n');
  assert.equal(screenQuestion(typed), null, 'words typed in the input box were read as a choice');
  const listed = ['⏺ What I did:', '', '  1. Fixed the screen', '  2. Added a test', ''].join('\n');
  assert.equal(screenQuestion(listed), null, 'Claude\'s numbered list was read as a choice');
  const status = ['⏺ Done.', '', RULE, '❯ 1. what I type', RULE, '                              CK-782 +2', ''].join('\n');
  assert.equal(screenQuestion(status), null, 'a status row standing right under the input box was read as an option');
  const far = [...PLAN.split('\n').slice(0, -3), 'one', 'two', 'three', 'four', ''].join('\n');
  assert.equal(screenQuestion(far), null, 'options with Claude\'s text under them were read as an open choice');
});

test('a question taller than the window is read from the history over it, at the width of its own rules', () => {
  const asked = ASKED.split('\n');
  const at = asked.indexOf('│ steps" stands at the bottom. What to do?');
  const long = Array.from({ length: 60 }, (_, k) => `│ point ${k + 1}`);
  const screen = ['an old line of a wider window', '─'.repeat(80), 'more of it', ...asked.slice(0, at + 1), '│', ...long, ...asked.slice(at + 1)].join('\n');
  const q = screenQuestion(screen);
  assert.ok(q.text.startsWith('CK-763 "the steps are pressed — nothing is seen, one has to scroll". As I read it:'),
    `the top of a tall question is lost, or wrapped at the width of an old rule: ${q.text.slice(0, 80)}`);
  assert.ok(q.text.endsWith('point 60'));
  assert.equal(q.text.split('\n').filter((l) => /^point /.test(l)).length, 60);
  assert.equal(q.tabs.length, 4, 'the tabs over a tall question are lost');
  assert.equal(q.cut, undefined, 'a question read whole says it is cut');
  // the window alone: the question goes over its top — the chat is told to read it again with the history
  const window = screen.split('\n').slice(-40).join('\n');
  assert.equal(screenQuestion(window).cut, true, 'a question cut at the top of the window does not say so');
  assert.equal(screenQuestion(ASKED).cut, undefined);
  assert.equal(q.ruled, true);
  // a question with no bar at the top of the window is not cut; history over it with a rule of the input box is not it
  const box = ['Ready.', RULE, '❯ ', RULE, '  ? for shortcuts', ' Do you want to make this edit?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n');
  assert.equal(screenQuestion(box.split('\n').slice(-5).join('\n')).cut, undefined, 'a short dialog at the top of the window asks for the history');
  assert.equal(screenQuestion(box).ruled, undefined, 'the rule of the input box was taken for the top of the dialog');
  // no rule within reach: only the block right over the options, not the conversation above
  const plain = ['⏺ old words', ...Array.from({ length: 250 }, (_, k) => `line ${k}`), '', 'Which one?', '', '❯ 1. This', '  2. That', '', 'Enter to select · Esc to cancel'].join('\n');
  assert.equal(screenQuestion(plain).text, 'Which one?');
});

// whole suite green
test('the chat reads a question cut at the top of the window again with the history over it, and only a ruled one', async () => {
  const asked = ASKED.split('\n');
  const at = asked.indexOf('│ steps" stands at the bottom. What to do?');
  const long = Array.from({ length: 60 }, (_, k) => `│ point ${k + 1}`);
  const history = ['an old line', ...asked.slice(0, at + 1), '│', ...long, ...asked.slice(at + 1)].join('\n');
  const window = history.split('\n').slice(-40).join('\n');
  let asks = 0;
  const q = await wholeChoice(window, async () => { asks += 1; return history; });
  assert.equal(asks, 1);
  assert.ok(q.text.startsWith('CK-763'), `the top of a tall question is lost: ${q.text.slice(0, 60)}`);
  assert.equal(q.tabs.length, 4);
  assert.equal('cut' in q || 'ruled' in q, false, 'the marks of reading go out to the page');
  // the history has no rule over the dialog — the window's own reading stays
  const bare = history.split('\n').filter((l) => !/^─+$/.test(l)).join('\n');
  const kept = await wholeChoice(window, async () => bare);
  assert.equal(kept.text, screenQuestion(window).text);
  // a question whole in the window asks nothing more; no capture — the window's reading
  asks = 0;
  assert.equal((await wholeChoice(ASKED, async () => { asks += 1; return ''; })).tabs.length, 4);
  assert.equal(asks, 0);
  assert.equal((await wholeChoice(window, async () => null)).text, screenQuestion(window).text);
  assert.equal(await wholeChoice('no question here', async () => history), null);
});

// no box and no arrows; its free answer is «Type something else». The layout of a screen captured live at 87 columns
// (an AskUserQuestion of four questions, three answered), with English words in place of the owner's. The chat put the row
// into the question's text («Ask IB-1166 IB-801 IB-828 IB-730 Submit»), lost the tabs once one was answered, and drew the
// free answer as an option to press.
const WIDE = '─'.repeat(87);
const NEW_TABS = (row) => [
  '  We have two more to settle.\x1b[38;5;246m · summary\x1b[39m',
  '',
  WIDE,
  row,
  '',
  '  \x1b[2m│\x1b[0m CK-730 (the speed of a heavy 4K edit): finding faces got faster (126 → 116 s), finding the',
  '  \x1b[2m│\x1b[0m cuts did not — every speed-up changed the cuts themselves. What to do?',
  '  \x1b[38;5;153m❯\x1b[39m \x1b[38;5;246m1.\x1b[39m \x1b[38;5;153mAccept it (Recommended)\x1b[39m',
  '       \x1b[38;5;246mHeavy 4K clips are rare; the cuts stay as they are.\x1b[39m',
  '    \x1b[38;5;246m2.\x1b[39m Speed the cuts up',
  '       \x1b[38;5;246mFind the cuts faster even if they change a little; the task stays \x1b[39m',
  '       \x1b[38;5;246mopen.\x1b[39m',
  '    \x1b[38;5;246m3. Type something else\x1b[39m',
  '',
  '  \x1b[38;5;246m↑/↓ to navigate · ←/→ to switch · Enter to select · Esc to cancel\x1b[39m',
  '\x1b[38;5;244m─────────────────────────────────────────────────────────────────────────────\x1b[39m \x1b[38;5;244mCK-1270\x1b[39m \x1b[38;5;244m─',
  '',
].join('\n');

test('the tabs of Claude Code 2.1.341: answered ones, the open one, none answered yet — never the words of the question', () => {
  const q = screenQuestion(NEW_TABS('  \x1b[1mAsk\x1b[0m  CK-1166 ✔   CK-801 ✔   CK-828 ✔  \x1b[1;7m CK-730 \x1b[0m  Submit'));
  assert.deepEqual(q.tabs, [{ label: 'CK-1166', done: true }, { label: 'CK-801', done: true }, { label: 'CK-828', done: true },
    { label: 'CK-730', done: false, current: true }, { label: 'Submit', done: false }]);
  assert.equal(q.text, 'CK-730 (the speed of a heavy 4K edit): finding faces got faster (126 → 116 s), finding the cuts did not — every speed-up changed the cuts themselves. What to do?');
  assert.deepEqual(q.options.map((o) => [o.n, o.label, Boolean(o.other)]), [[1, 'Accept it (Recommended)', false], [2, 'Speed the cuts up', false], [3, 'Type something else', true]]);
  assert.equal(q.options[1].note, 'Find the cuts faster even if they change a little; the task stays open.');
  const first = screenQuestion(NEW_TABS('  \x1b[1mAsk\x1b[0m \x1b[1;7m CK-1166 \x1b[0m  CK-801   CK-828   CK-730   Submit'));
  assert.deepEqual(first.tabs.map((t) => [t.label, t.done, Boolean(t.current)]),
    [['CK-1166', false, true], ['CK-801', false, false], ['CK-828', false, false], ['CK-730', false, false], ['Submit', false, false]]);
  assert.doesNotMatch(first.text, /Ask|Submit/);
  // the same screen without its attributes (a plain capture) still has its tabs, only not which is open
  const plain = screenQuestion(NEW_TABS('  Ask  CK-1166   CK-801 ✔   Submit').replace(/\x1b\[[0-9;]*m/g, ''));
  assert.deepEqual(plain.tabs, [{ label: 'CK-1166', done: false }, { label: 'CK-801', done: true }, { label: 'Submit', done: false }]);
  // the open tab of the old row is the reversed one as well
  const old = screenQuestion(ASKED.replace('←  ☐ Steps  ☐ Wizard', '←  \x1b[7m☐ Steps\x1b[0m  ☐ Wizard'));
  assert.deepEqual(old.tabs[0], { label: 'Steps', done: false, current: true });
  assert.equal(old.tabs.filter((t) => t.current).length, 1);
});

test('a question of 2.1.341 taller than the window is read whole from the history, its row of tabs with no ✔ too', async () => {
  const tall = NEW_TABS('  \x1b[1mAsk\x1b[0m \x1b[1;7m CK-1166 \x1b[0m  CK-801   Submit');
  const lines = tall.split('\n');
  const window = lines.slice(5).join('\n'); // the window starts inside the question: its top is in the history
  const q = await wholeChoice(window, async () => tall);
  assert.deepEqual(q.tabs.map((t) => t.label), ['CK-1166', 'CK-801', 'Submit'], 'the whole question was not taken: its tab row read as other words');
  assert.match(q.text, /^CK-730/);
});

test('an answered tab open again keeps its mark of the open one: reversed with a space on each side and ✔ (CK-1132)', () => {
  const q = screenQuestion(NEW_TABS('  \x1b[1mAsk\x1b[0m  CK-1166 ✔  \x1b[1;7m CK-801 ✔ \x1b[0m  CK-828   Submit'));
  assert.deepEqual(q.tabs.filter((t) => t.current), [{ label: 'CK-801', done: true, current: true }]);
});
test('the open tab is told from the others by its look (CK-1132)', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');
  assert.match(read('style.css'), /\.ask-tab\.now \{[^}]*font-weight: 600/);
  assert.match(read('js/chat.js'), /ask-tab\$\{[^`]*current \? ' now'/, 'the class of the open tab is not put on it');
});

test('a confirmation without numbers is a choice: its whole text, the path put together, its options in order', () => {
  const at = (n) => ['', ' Trust this folder?', '', ' │ /private/tmp/some-long-dir/projects/a-lon', ' │ g-name', '',
    ' Files here can run code without asking.', ' Learn more', '',
    `${n === 1 ? ' ❯ ' : '   '}No, exit`, `${n === 2 ? ' ❯ ' : '   '}Yes, I trust this folder`, '', ' enter to confirm · esc to cancel'].join('\n');
  const q = screenQuestion(at(1));
  assert.equal(q.text, 'Trust this folder?\n\n/private/tmp/some-long-dir/projects/a-long-name\n\nFiles here can run code without asking. Learn more');
  assert.deepEqual(q.options.map((o) => [o.n, o.label, o.cursor]), [[1, 'No, exit', true], [2, 'Yes, I trust this folder', false]]);
  assert.equal(q.arrows, true, 'the page would press a number that does nothing');
  assert.deepEqual(screenQuestion(at(2)).options.map((o) => o.cursor), [false, true]);
  assert.equal(screenQuestion(at(2)).text, q.text);
  assert.equal(screenQuestion(ASKED).arrows, undefined);
});

test('CK-1179: not a confirmation without numbers — a list with rows of its own shape, a picker, words with no cursor', () => {
  const foot = 'Enter to confirm · Esc to cancel';
  assert.equal(screenQuestion(['Pick', '', ' ❯ one', '     about it', '   two', '', foot].join('\n')), null);
  assert.equal(screenQuestion(['Resume a session', '', ' ❯ one', '   two', '', 'Enter to select · Esc to cancel'].join('\n')), null);
  assert.equal(screenQuestion(['Some words', 'and more of them', '', foot].join('\n')), null);
});
