// test green, and so did ringing on each edit of a task already there — the board's main call to the person stood on nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../public/js/sse.js', import.meta.url), 'utf8');
/** A function of the page as it is written, up to its closing brace in the first column. */
const fn = (name) => {
  const at = SRC.indexOf(`function ${name}(`);
  assert.notEqual(at, -1, `sse.js has no ${name}`);
  return SRC.slice(at, SRC.indexOf('\n}', at) + 2);
};

function page({ settings = {}, permission = 'granted', tasks = [] } = {}) {
  const played = []; const notes = []; const opened = [];
  const set = { sound: true, soundReview: 'ding', soundDone: 'click', notifyReview: true, ...settings };
  class Notification { constructor(title, opts) { this.title = title; Object.assign(this, opts); notes.push(this); } close() {} }
  Notification.permission = permission;
  const names = ['playReviewSound', 'realTransition', 'maybeReviewSound', 'maybeReviewNotify'];
  const api = new Function('getSetting', 'playNamedSound', 'state', 'tr', 'Notification', 'window', 'openTaskFromNotification',
    `${names.map(fn).join('\n')}\nreturn { maybeReviewSound, maybeReviewNotify };`)(
    (k) => set[k], (id) => played.push(id), { tasks }, (s) => s, Notification, { focus() {} }, (...a) => opened.push(a));
  return { played, notes, opened, hear: (ev) => { api.maybeReviewSound(ev); api.maybeReviewNotify(ev); } };
}
const moved = (prev_status, status) => ({ type: 'task.updated', data: { id: 7, key: 'DM-7', title: 'Ship it', project: 'demo', prev_status, status } });

test('a task that reaches Review or Ready to ship rings with the chosen sound and shows a notification', () => {
  for (const [to, title] of [['review', 'A task is ready for review'], ['ready', 'A task waits for your word to ship']]) {
    const p = page({ settings: { soundReview: 'harp' } });
    p.hear(moved('doing', to));
    assert.deepEqual(p.played, ['harp'], to);
    assert.deepEqual(p.notes.map((n) => [n.title, n.body]), [[title, 'DM-7 · Ship it']]);
    p.notes[0].onclick();
    assert.deepEqual(p.opened, [['DM-7', 'demo']], 'a click on the notification does not open the task');
  }
});

test('an edit of a task already in Review, and a move elsewhere, are silent', () => {
  const p = page({ tasks: [{ id: 7, status: 'review' }] });
  p.hear(moved('review', 'review'));
  p.hear(moved('todo', 'doing'));
  p.hear({ type: 'task.updated', data: { id: 7, key: 'DM-7', status: 'review' } }); // an event without prev_status
  p.hear({ type: 'comment.added', data: { id: 7, status: 'review' } });
  assert.deepEqual([p.played, p.notes], [[], []]);
});

test('the sound and the notification are switched off apart from each other', () => {
  const quiet = page({ settings: { sound: false } });
  quiet.hear(moved('doing', 'review'));
  assert.deepEqual([quiet.played.length, quiet.notes.length], [0, 1]);
  for (const p of [page({ settings: { notifyReview: false } }), page({ permission: 'default' })]) {
    p.hear(moved('doing', 'review'));
    assert.deepEqual([p.played.length, p.notes.length], [1, 0]);
  }
});

test('the stream hands each event to both', () => {
  const body = fn('streamMessage');
  assert.match(body, /maybeReviewSound\(ev\)/, 'the stream does not ring');
  assert.match(body, /maybeReviewNotify\(ev\)/, 'the stream shows no notification');
});
