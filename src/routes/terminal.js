import { resolveTask } from './tasks.js';
import { pickOption, sayToTerminal, stillAsked } from '../terminal-say.js';
import { typing } from '../chat-queue.js';
import { COLS_MAX, COLS_MIN, KEYS, REPLY_MAX, foreign, noteLook, otherBoardRefusal, phantomMessage, phantomResize, phantomStop, questionOpen, taskTerminal, tmuxRefusal, trustAsk, widthFor } from '../phantom.js';
import { logError } from '../db.js';
import { scalarQuery } from '../query-params.js';
import { SESSION_ID_RE } from '../claude-sessions.js';
import { createScreens } from '../term-screens.js';
import { stoppedByPerson } from '../auto-resume.js';
import { timed } from '../slow-watch.js';

const screens = createScreens();

export default async function terminalRoutes(app) {
  const taskOr404 = (req, reply) => {
    const t = resolveTask(req.params.id);
    if (!t) reply.code(404).send({ error: 'task not found' });
    return t;
  };

  app.get('/api/tasks/:id/terminal', async (req, reply) => {
    const t = taskOr404(req, reply); if (!t) return reply;
    const q = scalarQuery(req.query, ['cols', 'seen', 'delta']);
    if (q.error) return reply.code(400).send({ error: q.error });
    const cols = q.values.cols === undefined ? null : Number(q.values.cols);
    if (cols !== null && !(Number.isInteger(cols) && cols >= COLS_MIN && cols <= COLS_MAX)) {
      return reply.code(400).send({ error: `cols: a whole number from ${COLS_MIN} to ${COLS_MAX}` });
    }
    const term = await timed(req, 'terminal', taskTerminal(t.id, { screen: true })); // the steps of a slow answer go to its record
    if (!term) return { session: null };
    if (!foreign(term)) noteLook(term.session);
    if (term.unknown) return { session: term.session, unknown: true, ...(term.broken ? tmuxRefusal(term) : {}) };
    // a Claude that has exited cannot redraw itself: its last screen stays as it was laid out. A column or two
    // wider is not worth a redraw: the same card measures 46 in Chromium and 45 in Safari, and two of them
    // open at once would otherwise lay the window out again every second, one after the other (review)
    const want = cols === null ? null : widthFor(term.session, cols);
    const lay = want !== null && !term.dead && !foreign(term) && (term.cols === null || want < term.cols || want > term.cols + 2);
    if (lay && !(await timed(req, 'resize', phantomResize(term.session, want))).err) term.cols = want;
    // whether Claude waits on an open question (a permission, the trust of a folder, a choice): «Claude review» says
    term.question = !term.dead && questionOpen(term.screen);
    if (term.question && trustAsk(term.screen)) term.trust = true;
    return screens.answer(term, { seen: q.values.seen, delta: q.values.delta === '1' });
  });

  app.post('/api/tasks/:id/terminal', async (req, reply) => {
    const t = taskOr404(req, reply); if (!t) return reply;
    const { text, key, asked, pick } = req.body || {};
    if (text !== undefined && (typeof text !== 'string' || text.length > REPLY_MAX || text.includes('\0'))) {
      return reply.code(400).send({ error: `text: at most ${REPLY_MAX} characters, no NUL` });
    }
    if (key !== undefined && !KEYS.has(key)) return reply.code(400).send({ error: `key: one of ${[...KEYS].join(', ')}` });
    if (pick !== undefined && !(Number.isInteger(pick) && pick >= 1 && asked && !text && !key)) return reply.code(400).send({ error: 'pick: the place of an option of `asked`, without text or key' });
    if (!text && !key && !pick) return reply.code(400).send({ error: 'text or key' });
    const { session } = req.body;
    if (session !== undefined && !(typeof session === 'string' && SESSION_ID_RE.test(session))) return reply.code(400).send({ error: 'session: a session id' });
    if (asked !== undefined && !(typeof asked?.text === 'string' && Array.isArray(asked.options))) return reply.code(400).send({ error: 'asked: {text, options}' });
    const term = await taskTerminal(t.id, { session });
    if (!term) return reply.code(404).send({ error: 'no Claude of the board works on this task' });
    if (term.unknown) return reply.code(409).send(tmuxRefusal(term));
    if (term.dead) return reply.code(409).send({ error: 'Claude has exited in this terminal' });
    if (term.other) return reply.code(409).send(otherBoardRefusal(term.other));
    const r = await typing(term.session, async () => (pick ? pickOption(term.session, asked, pick) : asked && !(await stillAsked(term.session, asked)) ? { refused: 'asked' }
      : sayToTerminal(t, term.session, { text, key, checked: true })));
    if (r.refused === 'asked') return reply.code(409).send({ error: 'Claude does not ask this any more — nothing was answered', reason: 'asked' });
    if (r.refused) return reply.code(409).send(r.refused === 'other-board' ? otherBoardRefusal(r) : tmuxRefusal({}));
    if (r.err) {
      logError('server', 'terminal', `typing into the terminal failed: ${r.err.message}`, r.text);
      return reply.code(500).send({ error: r.text || r.err.message });
    }
    return r;
  });

  // (src/phantom.js, phantomMessage); 409 with `reason` — question, busy, gone — and nothing typed
  app.post('/api/tasks/:id/terminal/message', async (req, reply) => {
    const t = taskOr404(req, reply); if (!t) return reply;
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > REPLY_MAX || text.includes('\0')) {
      return reply.code(400).send({ error: `text: a message of at most ${REPLY_MAX} characters, no NUL` });
    }
    const term = await taskTerminal(t.id);
    if (!term) return reply.code(404).send({ error: 'no Claude of the board works on this task', reason: 'gone' });
    if (term.unknown) return reply.code(409).send(tmuxRefusal(term));
    if (term.other) return reply.code(409).send(otherBoardRefusal(term.other));
    const r = await phantomMessage(term.session, t.key, text.trim());
    if (r.refused) {
      const why = { question: 'Claude is asking a question in its terminal', busy: 'Claude is in the middle of its work', gone: 'Claude has exited in this terminal' };
      return reply.code(409).send({ error: why[r.refused], reason: r.refused, typed: Boolean(r.typed) });
    }
    if (r.err) {
      logError('server', 'terminal', `a message to the terminal failed: ${r.err.message}`, r.text);
      return reply.code(500).send({ error: r.text || r.err.message });
    }
    return { ok: true, session: term.session };
  });

  app.delete('/api/tasks/:id/terminal', async (req, reply) => {
    const t = taskOr404(req, reply); if (!t) return reply;
    const q = scalarQuery(req.query, ['session']);
    const { session } = q.values || {};
    if (q.error || (session !== undefined && !SESSION_ID_RE.test(session))) return reply.code(400).send({ error: q.error || 'session: a session id' });
    const term = await taskTerminal(t.id, { session });
    if (!term) return reply.code(404).send({ error: 'no Claude of the board works on this task' });
    if (term.unknown) return reply.code(409).send(tmuxRefusal(term)); // whose it is cannot be told either
    if (term.other) return reply.code(409).send(otherBoardRefusal(term.other));
    const stop = await phantomStop(term.session);
    // the person's word: the automation that goes on with cut work must not bring this one back (only their Continue) —
    // a Claude that was alive and is stopped now; closing the screen of one that had exited already (killed from outside)
    // is not a word about going on with it
    if (!term.dead && !stop.err) stoppedByPerson(term.session);
    return { ok: true, session: term.session };
  });
}
