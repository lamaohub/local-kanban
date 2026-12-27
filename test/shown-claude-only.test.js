// server's side was guarded (test/two-claudes.test.js), the page's was not: with the session taken out of what the card
// and a column of Terminals send, the whole suite stayed green — and the words, the keys and «Stop» went to the
// other Claude again. And Shift+↑/↓ past the edge of a priority. The page's own functions, run in node:vm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DEFAULT_SORT, slotPositions } from '../public/js/order.js';

const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');
const [drawer, terms, board] = ['drawer.js', 'now-terms.js', 'board.js'].map(read);
const take = (src, head, end = '\n}\n') => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, head);
  return src.slice(at, src.indexOf(end, at) + end.length).replace(/^export /, '');
};
const SID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const plain = (x) => JSON.parse(JSON.stringify(x));

/** `code` in a page of stand-ins; every request goes to `box.sent`. */
function run(code, extra) {
  const box = {
    sent: [], tr: (s) => s, seg: encodeURIComponent, setTimeout, Date,
    refusalText: () => ({}), refusalLine: () => '', sayRefused() {}, styledAlert() {}, styledConfirm: async () => true, selectingIn: () => false,
    ...extra,
  };
  box.api ||= async (method, url, body) => { box.sent.push([method, url, ...(body ? [body] : [])]); return {}; };
  vm.runInNewContext(code, box);
  return box;
}

test('the card: words, keys and «Stop» name the Claude on its screen', async () => {
  const box = run(`${take(drawer, 'async function termSend(')}${take(drawer, 'async function termStop(')}this.send = termSend; this.stop = termStop;`, {
    $: () => ({ querySelector: () => null }), termKey: 'TC-1', termInfo: { session: SID, dead: false }, termPressed: false, termFollow: false, termSeen: null,
    termSoon() {}, stopTermPoll() {}, showWorkTab() {}, savedTab: () => 'chat', drawerTask: null, state: { drawerKey: 'TC-1' },
  });
  assert.equal(await box.send({ text: '1' }), true);
  await box.stop();
  assert.deepEqual(plain(box.sent), [['POST', '/api/tasks/TC-1/terminal', { text: '1', session: SID }], ['DELETE', `/api/tasks/TC-1/terminal?session=${SID}`]]);
});

test('a column of Terminals: words and ✕ name the Claude on its screen', async () => {
  const c = { id: 'col', key: 'TC-1', live: true, ended: false, base: { session: SID }, el: { querySelector: () => null } };
  const box = run(`${take(terms, 'const shownSession =', ';\n')}${take(terms, 'async function send(')}${take(terms, 'async function closeColumn(')}this.send = send; this.close = closeColumn;`, {
    soon() {}, closed: new Map(), drafts: new Map(), cols: new Map(), drop() {}, stop() {}, renderNow() {},
  });
  assert.equal(await box.send(c, { key: 'Escape' }), true);
  await box.close(c);
  assert.deepEqual(plain(box.sent), [['POST', '/api/tasks/TC-1/terminal', { key: 'Escape', session: SID }], ['DELETE', `/api/tasks/TC-1/terminal?session=${SID}`]]);
});

test('Shift+↑/↓ steps inside the priority of the card, and stops at its edge', async () => {
  const tasks = [
    { id: 1, key: 'TC-1', priority: 3, position: 9 }, { id: 2, key: 'TC-2', priority: 0, position: 1 }, { id: 3, key: 'TC-3', priority: 0, position: 2 },
  ].map((t) => ({ ...t, status: 'todo', pinned: 0 }));
  const body = { querySelectorAll: () => tasks.map((t) => ({ dataset: { id: String(t.id) } })) };
  const box = run(`${take(board, 'export function shownTasks(')}${take(drawer, 'export async function kbMoveCard(')}this.move = kbMoveCard;`, {
    state: { tasks, kbCursor: 2 }, DEFAULT_SORT, colSort: () => DEFAULT_SORT, slotPositions, refresh: async () => {}, setKbCursor() {},
    $: () => ({ querySelector: () => ({ closest: () => body }) }),
  });
  await box.move(-1, 0); // over it stands a card of a higher priority
  assert.deepEqual(box.sent, [], 'a step past the edge of the priority moves the card');
  await box.move(1, 0);
  assert.equal(box.sent.length, 1);
  assert.ok(box.sent[0][2].position > 2, 'the step down does not put the card under the next one');
});
