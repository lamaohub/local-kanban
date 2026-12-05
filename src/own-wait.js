
import { open, stat } from 'node:fs/promises';
import { findTranscript } from './claude-sessions.js';

/** Longer than this from the end of the turn, a wait for its own command reads as a wait for the person again. */
export const OWN_WAIT_MAX_MS = 2 * 3600_000;
const TAIL_STEPS = [256 * 1024, 2 * 1024 * 1024, 8 * 1024 * 1024]; // a turn longer than 8 MB is not read: "waits for you"

/* Background work that does not end by itself: Claude does not wait for it, it keeps it running. */
const SERVICE = [
  /\bssh\b[^|;&\n]*\s-[A-Za-z]*[NLRD]/, // a tunnel: -N, -L, -R, -D
  /\btail\s+(-[A-Za-z]*[fF]|--follow)/,
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview|watch)\b/,
  /\b(vite|nodemon|http-server|live-server)\b|\bnext\s+(dev|start)\b|\bhttp\.server\b/,
  /\bpm2\s+logs\b|\bcaffeinate\b|(^|[\s;&|])watch\s/,
];
export const isService = (command) => SERVICE.some((re) => re.test(String(command || '')));

/** A line that starts a turn: the person's words or a notification Claude Code wakes Claude with — a `user` line that
    is not a tool's answer, not a skill text Claude Code puts in (`isMeta`), not a helper's line. */
function startsTurn(d) {
  if (d.type !== 'user' || d.isMeta || d.isSidechain) return false;
  const c = d.message?.content;
  if (typeof c === 'string') return true;
  return Array.isArray(c) && c.some((b) => b?.type === 'text') && !c.some((b) => b?.type === 'tool_result');
}

/** Whether a turn-starting line is a notification Claude Code woke Claude with, not the person's words. */
function woken(d) {
  const c = d.message?.content;
  const text = typeof c === 'string' ? c : (c || []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  return text.trimStart().startsWith('<task-notification>');
}

export const STOPS = new Set(['TaskStop', 'KillShell', 'KillBash']);
export const inBackground = (input) => input?.run_in_background === true || input?.run_in_background === 'true';

const MOVED = /^Command did not complete within [^\n]*? and was moved to the background \(ID: (\w+)\)/;
const FORKED = /^Skill "[^"\n]{1,200}" launched \(forked execution, running in the background\)/;
const ASYNC_AGENT = /^Async agent launched successfully\.(?:[^\n]*\nagentId: (\w+))?/;
const WORKFLOW = /^Workflow launched in background\. Task ID: (\w+)/;
const RESUMED = /^\{"success":true,"message":"Resuming agent [^"\n]*","resumedAgentId":"(\w+)"/;
const isObj = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const NOTE_BLOCK = /<task-notification>[\s\S]*?<\/task-notification>/g;
const INTERIM = /is waiting on its own background work|with background work of its own still running|the result below may be interim/;
export const promptText = (p) => (typeof p === 'string' ? p
  : Array.isArray(p) ? p.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : null);
export function handedIn(d) {
  if (d?.type === 'queue-operation') return d.operation === 'enqueue' && typeof d.content === 'string' ? d.content : null;
  if (d?.type === 'attachment') return d.attachment?.type === 'queued_command' ? promptText(d.attachment.prompt) : null;
  if (d?.type !== 'user' || d.isSidechain) return null;
  const c = d.message?.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c) || c.some((b) => b?.type === 'tool_result')) return null;
  return c.filter((b) => b?.type === 'text').map((b) => String(b.text ?? '')).join('\n');
}
const handedText = (raw) => {
  let d;
  try { d = JSON.parse(raw); } catch { return null; }
  return handedIn(d);
};
/** The notifications of a text Claude Code handed in: [{id, tasks, status, final}] — `final` unless the words are
    interim. One block may name several works: «3 background agents didn't finish before the previous session ended». */
export function notesIn(text) {
  return [...String(text ?? '').matchAll(NOTE_BLOCK)].map(([b]) => ({
    id: /<tool-use-id>([^<\s]+)<\/tool-use-id>/.exec(b)?.[1] || null, tasks: [...b.matchAll(/<task-id>([^<\s]+)<\/task-id>/g)].map((m) => m[1]),
    status: /<status>([^<\s]+)<\/status>/.exec(b)?.[1] || 'completed', final: !INTERIM.test(b),
  }));
}
/* The report of a helper handed back, by what Claude Code says of the line, not by its text. A report is delivered as a
   meta line of the user or a command queued while Claude worked, with its origin — `{kind: 'peer', senderTaskId, body:
   '[Subagent hand-back] …', handback?: true}` (all 1247 deliveries since 26.09.2026); `from` may be a name
   («code-review» for a forked skill), `senderTaskId` is the work. A text can only look like one: a quote in a helper's
   message or a notification's result, a person's pasted words — and the queue operation that announces a report first
   carries no origin, as the person's queued words do; its delivery follows within seconds. */
export function reportOf(d) {
  if (!d || d.isSidechain) return null;
  const o = d.type === 'user' && d.isMeta ? d.origin
    : d.type === 'attachment' && d.attachment?.type === 'queued_command' ? d.attachment.origin : null;
  // `handback: true` in newer Claude Code; the frame's line in `body` in all (harness notes may come before it)
  if (o?.kind !== 'peer' || (o.handback !== true && !/(?:^|\n)\[Subagent hand-back\]/.test(String(o.body ?? '')))) return null;
  const task = typeof o.senderTaskId === 'string' && o.senderTaskId ? o.senderTaskId : typeof o.from === 'string' && o.from ? o.from : null;
  // `handbackToolUseId` is a step of the helper's own transcript, not the launch: no use here
  return task ? { task, ...(typeof o.from === 'string' && o.from !== task ? { from: o.from } : {}) } : null;
}
/** Whether the raw transcript line `raw` tells of the end of the work started by step `id` (its task `task`). */
export function endsIn(raw, id, task) {
  if (!raw.includes('<task-notification>') && !raw.includes('[Subagent hand-back]') && !raw.includes('"handback":true')) return false;
  let d;
  try { d = JSON.parse(raw); } catch { return false; }
  const back = reportOf(d);
  if (back) return Boolean(task) && back.task === task;
  const text = handedIn(d);
  if (!text) return false;
  return notesIn(text).some((n) => n.final && (n.id === id || (task && n.tasks.includes(task))));
}
const STATUS_ENDS = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled']);
export function statusEnds(raw, task) {
  if (!task || !raw.includes('"task_status"') || !raw.includes(task)) return false;
  let d;
  try { d = JSON.parse(raw); } catch { return false; }
  const a = d?.type === 'attachment' ? d.attachment : null;
  return a?.type === 'task_status' && a.taskId === task && STATUS_ENDS.has(a.status);
}
/* the helper's message as Claude Code hands it in (`handedIn`), not as it waits in the queue — not a quote of it in
   Claude's words or in a tool's answer (Claude reading its own transcript) */
const helperWrote = (raw, task) => {
  if (!raw.includes('<agent-message') || !raw.includes(task) || raw.includes('"queue-operation"')) return false;
  return Boolean(handedText(raw)?.includes(`<agent-message from="${task}"`));
};
const notesOf = (raw, task) => raw.includes('<task-notification>') && raw.includes(task) && notesIn(handedText(raw)).some((n) => n.tasks.includes(task));
/** Whether the lines `rest` (raw, oldest first) tell of the end of work `id` (its task `task`). */
export function endedAmong(rest, id, task) {
  let wrote = false;
  const reports = []; // reports handed back before the launch knew its work: they count once it does
  for (const raw of rest) {
    if (endsIn(raw, id, task) || statusEnds(raw, task)) return true;
    if (task && wrote && notesOf(raw, task)) return true;
    if (task && helperWrote(raw, task)) wrote = true;
    // both, and the end after it may name the work alone
    if (!task && (raw.includes('[Subagent hand-back]') || raw.includes('"handback":true'))) reports.push(raw);
    if (!task && raw.includes(id) && raw.includes('<task-id>')) {
      task = notesIn(handedText(raw)).find((n) => n.id === id)?.tasks[0] || null;
      if (task && reports.some((r) => endsIn(r, id, task))) return true;
    }
  }
  return false;
}
/** Whether the answer `b` (a tool_result of the transcript line `d`) says its step runs on in the background: the id of
    that work ('' when the answer names none), or null. What Claude Code writes after a step is read only when the line
    holds this one answer — with several, it is nobody's — and then it alone decides. */
export function wentBackground(d, b) {
  const blocks = Array.isArray(d?.message?.content) ? d.message.content : [];
  const r = blocks.filter((x) => x?.type === 'tool_result').length === 1 ? d.toolUseResult : null;
  if (isObj(r)) {
    if (typeof r.backgroundTaskId === 'string' && r.backgroundTaskId) return r.backgroundTaskId;
    if (r.status === 'forked' && r.background === true) return typeof r.agentId === 'string' ? r.agentId : '';
    if (r.status === 'async_launched') return String(r.agentId || r.taskId || '');
    if (typeof r.resumedAgentId === 'string' && r.resumedAgentId) return r.resumedAgentId;
    return null;
  }
  const c = b?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => String(x.text ?? '')).join('\n') : '';
  const moved = MOVED.exec(text);
  if (moved) return moved[1];
  const launched = ASYNC_AGENT.exec(text) || WORKFLOW.exec(text) || RESUMED.exec(text);
  if (launched) return launched[1] || '';
  return FORKED.test(text) ? '' : null;
}
const TURN_LINES = new Set(['assistant', 'user', 'system']);

export function ownWaitIn(lines, { whole = true } = {}) {
  const parsed = [];
  for (const raw of lines) {
    let d;
    try { d = JSON.parse(raw); } catch { d = null; }
    parsed.push({ d, raw });
  }
  const starts = [];
  for (let i = 0; i < parsed.length; i += 1) if (parsed[i].d && startsTurn(parsed[i].d)) starts.push(i);
  if (!starts.length) return null;
  let first = starts.length - 1;
  while (first > 0 && !woken(parsed[starts[first]].d)) first -= 1;
  const from = starts[first];
  const turnEnd = (i) => { // the time of the last line of the turn line i is in
    const next = starts.find((s) => s > i) ?? parsed.length;
    for (let j = next - 1; j > i; j -= 1) {
      const d = parsed[j].d; // not the lines Claude Code writes about its next request (`api-request`…)
      const t = TURN_LINES.has(d?.type) ? Date.parse(d.timestamp) : NaN;
      if (Number.isFinite(t)) return t;
    }
    return null;
  };
  const deeper = woken(parsed[from].d);
  const launched = new Map(); // tool_use id → {at, task}
  const steps = new Map();
  const stopped = new Map();  // background task id Claude stopped itself → the line of its last stop
  for (let i = deeper ? 0 : from + 1; i < parsed.length; i += 1) {
    const d = parsed[i].d;
    if (!d || d.isSidechain || !Array.isArray(d.message?.content)) continue;
    for (const b of d.message.content) {
      if (d.type === 'assistant' && b?.type === 'tool_use') {
        if (STOPS.has(b.name)) stopped.set(String(b.input?.task_id ?? b.input?.shell_id ?? ''), i);
        if (!b.id) continue;
        const helper = b.name !== 'Bash';
        if (i < from && !helper) continue; // before the woken turn: helpers only
        const service = !helper && isService(b.input?.command);
        if (!inBackground(b.input)) { steps.set(b.id, { at: i, service }); continue; }
        if (service) continue;
        launched.set(b.id, { at: i, task: null });
      } else if (d.type === 'user' && b?.type === 'tool_result' && launched.has(b.tool_use_id)) {
        // refused (a permission denied, a bad input): it never ran — counted, it held Claude «at work» for two hours
        if (b.is_error === true) { launched.delete(b.tool_use_id); continue; }
        const text = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
        launched.get(b.tool_use_id).task = wentBackground(d, b) || /with ID: (\w+)/.exec(text)?.[1] || null;
      } else if (d.type === 'user' && b?.type === 'tool_result' && steps.has(b.tool_use_id)) {
        const task = wentBackground(d, b);
        const step = steps.get(b.tool_use_id);
        if (task !== null && !step.service) launched.set(b.tool_use_id, { at: step.at, task: task || null });
      }
    }
  }
  // its notification (or the one Claude Code queued while the turn went on) names the work that ended — by the step, or
  // it stopped, not for one started after it
  const running = [...launched].filter(([id, { at, task }]) => !(task && stopped.get(task) > at)
    && !endedAmong(parsed.slice(at + 1).map((p) => p.raw), id, task));
  const cut = deeper || (first === 0 && !woken(parsed[from].d));
  if (!running.length) return cut && !whole && !reachesBack(parsed, starts[0]) ? null : { own: false };
  return { own: true, at: turnEnd(Math.max(...running.map(([, l]) => l.at))) };
}

function reachesBack(parsed, first) {
  const at = (p) => Date.parse(p.d?.timestamp);
  const times = parsed.map(at).filter(Number.isFinite);
  const cutTurn = parsed.slice(0, first).map(at).filter(Number.isFinite);
  const edge = cutTurn.length ? Math.max(...cutTurn) : times[0];
  return times.length > 0 && times.at(-1) - edge >= OWN_WAIT_MAX_MS;
}

const paths = new Map(); // sid → transcript path
const seen = new Map();  // path → {size, mtime, result}

/** The whole lines among the last `bytes` of the file at `path` of `size` bytes (api-break.js reads the same way). */
export async function tailLines(path, size, bytes) {
  const from = Math.max(0, size - bytes);
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    await fh.read(buf, 0, buf.length, from);
    const lines = buf.toString('utf8').split('\n');
    if (from > 0) lines.shift(); // cut in the middle of a line
    return lines.filter((l) => l.trim());
  } finally { await fh.close(); }
}

/** Whether the Claude of session `sid` waits for background work of its own (see above). Read only on a change of
    the transcript; false when it is not found or not read. `known` — its transcript, when the caller has it. */
export async function waitsOwnWork(sid, now = Date.now(), known = null) {
  if (known) paths.set(sid, known);
  let path = paths.get(sid);
  if (!path) {
    path = await findTranscript(sid);
    if (!path) return false;
    paths.set(sid, path);
  }
  let st;
  try { st = await stat(path); } catch { paths.delete(sid); return false; }
  let hit = seen.get(path);
  if (!hit || hit.size !== st.size || hit.mtime !== st.mtimeMs) {
    let result = { own: false };
    try {
      for (const bytes of TAIL_STEPS) {
        const r = ownWaitIn(await tailLines(path, st.size, bytes), { whole: bytes >= st.size || bytes === TAIL_STEPS.at(-1) });
        if (r) { result = r; break; }
        if (bytes >= st.size) break;
      }
    } catch { /* unreadable: say nothing new */ }
    hit = { size: st.size, mtime: st.mtimeMs, result };
    seen.set(path, hit);
    if (seen.size > 200) seen.delete(seen.keys().next().value);
  }
  const { own, at } = hit.result;
  return Boolean(own) && !(at && now - at >= OWN_WAIT_MAX_MS);
}
