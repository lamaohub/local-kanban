import { moveTyped, wordsMoveFrom } from './routes/tasks.js';
import { deliverChat, otherBoard, phantomScreen, phantomSend, questionOpen } from './phantom.js';
import { sameQuestion, screenQuestion, wholeChoice } from './question-screen.js';
import { isManual } from './task-shape.js';
import { resolveSkillPath } from './skills.js';

const MODE_START = /^\s*[!/#]/;
export const chatWords = (key, text) => (MODE_START.test(text) && !chatCommand(text) ? `${key}: ${text.trim()}` : text.trim());

const MODEL_CMD = /^\/model claude-[a-z]+-\d{1,2}(?:-\d{1,2})?(?:-\d{8})?(?:\[1m\])?$/;
const COMPACT_CMD = /^\/compact(?:\s|$)/;
const NOT_SKILLS = new Set(['clear', 'reset', 'new', 'exit', 'quit', 'login', 'logout', 'rewind', 'resume', 'model', 'compact',
  'config', 'permissions', 'hooks', 'init', 'doctor', 'upgrade', 'bug', 'memory', 'mcp', 'agents', 'ide', 'vim']);
/** The skill a chat's words call (`/name …`), or null. */
export function chatSkill(text) {
  const m = /^\/([A-Za-z0-9_-]{1,64})(?:\s|$)/.exec(String(text).trim());
  return m && !NOT_SKILLS.has(m[1].toLowerCase()) && resolveSkillPath(m[1]) ? m[1] : null;
}
/** Whether a chat's words are a command of its own that goes to Claude Code as it is. */
export function chatCommand(text) {
  const t = String(text).trim();
  return MODEL_CMD.test(t) || COMPACT_CMD.test(t) || chatSkill(t) !== null;
}

export const QUESTION_HISTORY = 200; // rows of the history over the window a question is read from (screenQuestion's ABOVE_MAX)
export async function stillAsked(session, asked) {
  const screen = (await phantomScreen(session, 0, { escapes: true })) ?? '';
  return sameQuestion(asked, await wholeChoice(screen, () => phantomScreen(session, QUESTION_HISTORY, { escapes: true })));
}

const PICK_LOOKS = 10;
const PICK_LOOK_MS = 150;
export async function pickOption(session, asked, n) {
  const read = async () => {
    const choice = screenQuestion((await phantomScreen(session, 0, { escapes: true })) ?? '');
    return choice?.arrows && n <= choice.options.length && sameQuestion(asked, choice) ? choice.options.findIndex((o) => o.cursor) + 1 : null;
  };
  let at = await read();
  if (at === null) return { refused: 'asked' };
  for (let i = Math.abs(n - at); i > 0; i--) {
    const r = await phantomSend(session, { key: n > at ? 'Down' : 'Up' });
    if (r.err) return { err: r.err, text: r.text };
  }
  for (let i = 0; i < PICK_LOOKS && at !== n; i++) {
    await new Promise((r) => { setTimeout(r, PICK_LOOK_MS); });
    at = await read();
    if (at === null) return { refused: 'asked' };
  }
  if (at !== n) return { refused: 'asked' };
  const r = await phantomSend(session, { key: 'Enter' });
  return r.err ? { err: r.err, text: r.text } : { ok: true, prep: [], doing: [] };
}

export async function sayToTerminal(t, session, { text, key, chat = false, images = [], checked = false }) {
  const other = checked ? null : await otherBoard(session);
  if (other) return other.silent ? { refused: 'tmux-slow' } : { refused: 'other-board', port: other.port };
  if (chat && typeof text === 'string') text = chatWords(t.key, text);
  // "no" to "Teach auto mode…?" after the hand-in sent the task from Review back to Doing). Read before typing: the
  // sign-in button types /login, and /exit typed in Review sent the task to Doing while its Claude left
  const said = typeof text === 'string' ? text.trim() : '';
  const words = (said || images.length) && !/^\d{1,2}$/.test(said) && (!said.startsWith('/') || (chat && chatSkill(said) !== null)) && !isManual(t.labels)
    && Object.values(wordsMoveFrom(t)).flat().includes(t.status) && !questionOpen((await phantomScreen(session, 0)) ?? '');
  const r = chat ? await deliverChat(session, { text, images }) : await phantomSend(session, { text, key, paste: chat, images });
  if (r.refused) return { refused: r.refused };
  if (r.err) return { err: r.err, text: r.text, ...(r.entered ? { entered: true } : {}) };
  // the task goes to Preparation, by a move of this very session (as ▶ moves it, but not marked as a start), so its
  // Claude keeps it when it says `kb mv <key> prep` itself. Keys alone (Esc, arrows, a bare Enter) are not work, nor is
  const moved = words ? moveTyped(t, session) : { prep: [], doing: [] };
  return { ok: true, ...moved };
}
