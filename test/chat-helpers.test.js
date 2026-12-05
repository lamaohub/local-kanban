// chats said «Claude works in the background…» with nothing under it while three and two helpers were at work.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let tmp, claude, dir, chat, wait;
let n = 0;

const line = (o) => `${JSON.stringify(o)}\n`;
const T0 = Math.floor((Date.now() - 3600_000) / 1000) * 1000;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const user = (s, text) => line({ type: 'user', timestamp: at(s), message: { role: 'user', content: text } });
const said = (s, text) => line({ type: 'assistant', timestamp: at(s), message: { content: [{ type: 'text', text }] } });
const call = (s, id, name, input) => line({ type: 'assistant', timestamp: at(s), message: { content: [{ type: 'tool_use', id, name, input }] } });
const answer = (s, id, text, toolUseResult) => line({ type: 'user', timestamp: at(s), toolUseResult, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const launched = (s, id, agent) => answer(s, id, `Async agent launched successfully. (internal)\nagentId: ${agent} (internal ID)\nThe agent is working in the background.`, { isAsync: true, status: 'async_launched', agentId: agent, description: 'x' });
const resumed = (s, id, agent) => answer(s, id, `{"success":true,"message":"Resuming agent ${agent.slice(0, 7)}"}`, { success: true, message: `Resuming agent ${agent.slice(0, 7)}`, resumedAgentId: agent, revivedAgentId: agent });
const note = (s, agent, status, id) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: `<task-notification>\n<task-id>${agent}</task-id>\n${id ? `<tool-use-id>${id}</tool-use-id>\n` : ''}<status>${status}</status>\n<summary>Agent</summary>\n</task-notification>` });
const end = (s) => line({ type: 'system', subtype: 'turn_duration', durationMs: 1000, timestamp: at(s) });
const sideAt = (when, name, text) => line({ type: 'assistant', isSidechain: true, timestamp: when, message: { content: [{ type: 'tool_use', id: `s${when}`, name, input: { description: text, command: text } }] } });
const side = (s, name, text) => sideAt(at(s), name, text);
const sideNow = (text) => sideAt(new Date().toISOString(), 'Bash', text);

function session(text, helpers = {}) {
  const base = `s${++n}`;
  const p = join(dir, `${base}.jsonl`);
  writeFileSync(p, text);
  mkdirSync(join(dir, base, 'subagents'), { recursive: true });
  for (const [agent, [toolUseId, lines]] of Object.entries(helpers)) {
    writeFileSync(join(dir, base, 'subagents', `agent-${agent}.meta.json`), JSON.stringify({ toolUseId }));
    writeFileSync(join(dir, base, 'subagents', `agent-${agent}.jsonl`), lines);
  }
  return p;
}
const tools = (c) => c.turns.flatMap((t) => t.items.filter((i) => i.kind === 'tool'));
const agent = (c) => tools(c).find((i) => i.tool === 'Agent');

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-chat-helpers-'));
  claude = mkdtempSync(join(tmpdir(), 'kb-chat-helpers-claude-'));
  dir = join(claude, 'projects', '-helpers');
  mkdirSync(dir, { recursive: true });
  Object.assign(process.env, { KB_DATA_DIR: tmp, KB_CLAUDE_DIR: claude });
  chat = await import('../src/chat-feed.js');
  wait = await import('../src/own-wait.js');
});
after(() => {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(claude, { recursive: true, force: true });
});

test('a helper launched with no flag runs until its notification', async () => {
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + launched(3, 'h1', 'a1') + said(4, 'Waiting.') + end(5);
  let c = await chat.transcriptChat(session(start, { a1: ['h1', side(6, 'Bash', 'Open the page')] }));
  assert.equal(agent(c).running, true, 'the launch read as a step of a second');
  assert.equal(agent(c).ms, undefined);
  assert.deepEqual(agent(c).helper, { steps: 1, now: { tool: 'Bash', text: 'Open the page' } });
  c = await chat.transcriptChat(session(start + note(90, 'a1', 'completed', 'h1'), { a1: ['h1', side(6, 'Bash', 'Open the page')] }));
  assert.equal(agent(c).running, false);
  assert.equal(agent(c).ms, 88_000);
});

test('the words of the launch say it when no record follows the answer', () => {
  const b = (text) => ({ content: [{ type: 'text', text }] });
  assert.equal(wait.wentBackground({}, b('Async agent launched successfully. (x)\nagentId: a7 (internal)')), 'a7');
  assert.equal(wait.wentBackground({}, b('Workflow launched in background. Task ID: w1\nSummary: y')), 'w1');
  assert.equal(wait.wentBackground({}, b('A file quoting: Async agent launched successfully.')), null, 'a quote read as a launch');
  assert.equal(wait.wentBackground({ message: { content: [{ type: 'tool_result' }] }, toolUseResult: { success: true, message: 'Message queued for delivery' } }, b('x')), null, 'a message to a running helper read as a launch');
});

test('a helper stopped and brought back through SendMessage runs again under its row, then ends', async () => {
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x', run_in_background: 'true' }) + launched(3, 'h1', 'a1')
    + call(100, 'stop', 'TaskStop', { task_id: 'a1' }) + note(101, 'a1', 'killed', 'h1')
    + answer(102, 'stop', '{"message":"Successfully stopped task"}', { message: 'Successfully stopped task', task_id: 'a1' }) + end(103);
  const helper = { a1: ['h1', side(50, 'Bash', 'First run')] };
  const stopped = await chat.transcriptChat(session(start, helper));
  assert.equal(agent(stopped).running, false, 'a stopped helper still runs');
  const back = start + user(1000, 'Go on') + call(1001, 'b1', 'SendMessage', { to: 'a1', message: 'Go on' }) + resumed(1002, 'b1', 'a1');
  let c = await chat.transcriptChat(session(back, helper));
  assert.equal(agent(c).running, true, 'a helper brought back reads as ended: the chat said nothing of it');
  assert.equal(agent(c).since, at(1002), 'in the background since when it came back');
  assert.equal(agent(c).ms, undefined);
  const msg = tools(c).find((i) => i.tool === 'SendMessage');
  assert.ok(!msg.running && msg.ms === 1000, 'the message itself is a step of a moment');
  // the end comes under the step that brought it back: the id of the SendMessage, not of the Agent
  c = await chat.transcriptChat(session(back + note(1500, 'a1', 'completed', 'b1'), helper));
  assert.equal(agent(c).running, false, 'the end named by the SendMessage did not reach the helper');
  assert.equal(agent(c).ms, 99_000 + 498_000, 'its time is its two runs, not the pause between them');
});

test('a stop of the first run does not end the second; a late note of the first neither', async () => {
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'x', prompt: 'x' }) + launched(3, 'h1', 'a1')
    + call(10, 'stop', 'TaskStop', { task_id: 'a1' }) + call(20, 'b1', 'SendMessage', { to: 'a1', message: 'Go on' }) + resumed(21, 'b1', 'a1');
  let c = await chat.transcriptChat(session(start));
  assert.equal(agent(c).running, true, 'a stop before the helper came back ended the run after it');
  // Claude Code writes the attachment when it takes the notification, with the moment it came
  const late = line({ type: 'attachment', timestamp: at(11), attachment: { type: 'queued_command', prompt: '<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>h1</tool-use-id>\n<status>killed</status>\n</task-notification>', commandMode: 'task-notification' } });
  c = await chat.transcriptChat(session(start + late));
  assert.equal(agent(c).running, true, 'a note of the run before ended this one');
});

test('a helper that ended and writes on runs again; a notification with no step ends it', async () => {
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'x', prompt: 'x' }) + launched(3, 'h1', 'a1') + note(100, 'a1', 'completed', 'h1');
  const first = side(50, 'Bash', 'Run');
  const c0 = await chat.transcriptChat(session(start, { a1: ['h1', first] }));
  assert.equal(agent(c0).running, false, 'a helper that wrote nothing after its end still runs');
  // the same, an hour on: it woke and went with its Claude, and no second end ever comes
  const gone = await chat.transcriptChat(session(start, { a1: ['h1', first + side(150, 'Bash', 'Woke and died')] }));
  assert.equal(agent(gone).running, false, 'a helper silent for hours reads as at work for ever');
  // no wake after a stop or a failure: the last line of a helper killed may come a moment after the note
  const killed = await chat.transcriptChat(session(start.replace('completed', 'killed'), { a1: ['h1', first + sideNow('Last words')] }));
  assert.equal(agent(killed).running, false, 'a helper killed read as woken');
  const woken = { a1: ['h1', first + sideNow('Woke on its own run')] };
  const c = await chat.transcriptChat(session(start, woken));
  assert.equal(agent(c).running, true, 'a helper writing past its notification read as ended');
  assert.equal(agent(c).ms, undefined);
  assert.deepEqual(agent(c).helper, { steps: 2, now: { tool: 'Bash', text: 'Woke on its own run' } });
  // ended again: Claude Code names only the helper, no step
  const again = await chat.transcriptChat(session(start + line({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(Date.now() + 60_000).toISOString(), content: '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>' }), woken));
  assert.equal(agent(again).running, false, 'an end naming no step was thrown away');
  assert.deepEqual(chat.notifications({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<status>completed</status>\n</task-notification>' }), []);
});

test('a workflow is a helper in the background, named by its launch, ended by its notification', async () => {
  const start = user(1, 'Go') + call(2, 'w1', 'Workflow', { script: 'export const meta = {}' })
    + answer(3, 'w1', 'Workflow launched in background. Task ID: wf1\nSummary: Audit of the board', { status: 'async_launched', taskId: 'wf1', taskType: 'local_workflow', summary: 'Audit of the board' });
  const step = (c) => tools(c).find((i) => i.tool === 'Workflow');
  let c = await chat.transcriptChat(session(start));
  assert.equal(step(c).running, true);
  assert.equal(step(c).text, 'Audit of the board');
  c = await chat.transcriptChat(session(start + note(90, 'wf1', 'completed', 'w1')));
  assert.equal(step(c).running, false);
});

test('a helper at work in a turn past the shown ones is still said', async () => {
  let text = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Old helper', prompt: 'x' }) + launched(3, 'h1', 'a1') + call(4, 'h2', 'Agent', { description: 'Quiet helper', prompt: 'x' }) + launched(5, 'h2', 'a2') + end(6);
  for (let i = 0; i < chat.TURNS_DEFAULT + 2; i += 1) text += user(10 + i * 2, `Turn ${i}`) + said(11 + i * 2, 'ok') + end(11 + i * 2);
  // now, and hours ago: a helper Claude never heard of again is not at work for ever
  const live = line({ type: 'assistant', isSidechain: true, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { description: 'Live step' } }] } });
  // header counts Claude waiting for it (OWN_WAIT_MAX_MS), and so does the same helper in a shown turn
  const c = await chat.transcriptChat(session(text, { a1: ['h1', live], a2: ['h2', side(40, 'Bash', 'Long ago')] }));
  assert.ok(!tools(c).some((i) => i.tool === 'Agent'), 'the turn is past the shown ones');
  assert.deepEqual(c.going.map((i) => i.text), ['Old helper', 'Quiet helper'], 'a live helper was lost, or one on a long quiet step left the list');
  assert.deepEqual(c.going[0].helper.now, { tool: 'Bash', text: 'Live step' });
  assert.ok(!JSON.stringify(c.going).includes('"id"'), 'the ids of the steps went to the page');
  // ended, then woke, past the shown turns; the note came a minute ago (the quiet one has ended by then)
  const ago = new Date(Date.now() - 60_000).toISOString();
  text += line({ type: 'queue-operation', operation: 'enqueue', timestamp: ago, content: '<task-notification>\n<task-id>a2</task-id>\n<tool-use-id>h2</tool-use-id>\n<status>completed</status>\n</task-notification>' });
  const ended = line({ type: 'queue-operation', operation: 'enqueue', timestamp: ago, content: '<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>h1</tool-use-id>\n<status>completed</status>\n</task-notification>' });
  const woke = await chat.transcriptChat(session(text + ended, { a1: ['h1', live] }));
  assert.deepEqual(woke.going?.map((i) => i.text), ['Old helper'], 'a helper that woke past the shown turns was lost');
  const quiet = await chat.transcriptChat(session(text + ended, { a1: ['h1', side(40, 'Bash', 'Before the end')] }));
  assert.equal(quiet.going, undefined, 'a helper that ended stayed at work');
});

test('the answer of a helper brought back is read from its words too, and a line of several answers names nobody', async () => {
  assert.equal(wait.wentBackground({}, { content: '{"success":true,"message":"Resuming agent a7","resumedAgentId":"a7xyz","pin":{}}' }), 'a7xyz');
  const two = line({ type: 'user', timestamp: at(3), toolUseResult: { status: 'async_launched', taskId: 'wf1', summary: 'Whose name is this' }, message: { content: [
    { type: 'tool_result', tool_use_id: 'h1', content: 'Async agent launched successfully. (x)\nagentId: a1 (y)' },
    { type: 'tool_result', tool_use_id: 'w1', content: 'Workflow launched in background. Task ID: wf1' },
  ] } });
  const c = await chat.transcriptChat(session(user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check', prompt: 'x' }) + call(2, 'w1', 'Workflow', { name: 'audit' }) + two));
  assert.equal(agent(c).text, 'Check', 'a step took the name of another');
  assert.equal(tools(c).find((i) => i.tool === 'Workflow').text, 'audit');
  assert.ok(tools(c).every((i) => i.running), 'one of two launched in a line read as a step of a moment');
});

test('Claude waits for a helper launched with no flag, and for one it brought back', () => {
  const ln = (s) => s.trim().split('\n');
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'x', prompt: 'x' }) + launched(3, 'h1', 'a1');
  assert.equal(wait.ownWaitIn(ln(start + said(4, 'Waiting.')))?.own, true, 'a Claude with a helper at work reads as waiting for the person');
  assert.equal(wait.ownWaitIn(ln(start + said(4, 'Waiting.') + note(90, 'a1', 'completed', 'h1')))?.own, false);
  const stopped = wait.ownWaitIn(ln(start + call(4, 'stop', 'TaskStop', { task_id: 'a1' }) + said(5, 'Stopped.')));
  assert.equal(stopped?.own, false, 'a helper Claude stopped itself is waited for');
  const back = user(1, 'Go on') + call(2, 'b1', 'SendMessage', { to: 'a1', message: 'Go on' }) + resumed(3, 'b1', 'a1') + said(4, 'Waiting.');
  assert.equal(wait.ownWaitIn(ln(back))?.own, true, 'a helper brought back is not waited for');
  assert.equal(wait.ownWaitIn(ln(back + note(90, 'a1', 'completed', 'b1')))?.own, false);
  const told = user(1, 'Tell it') + call(2, 'b1', 'SendMessage', { to: 'a1', message: 'x' }) + answer(3, 'b1', '{"success":true}', { success: true, message: 'Message queued for delivery to a1 at its next tool round.' }) + said(4, 'Told it.');
  assert.equal(wait.ownWaitIn(ln(told))?.own, false, 'a message to a helper at work read as work started');
  const stop = call(2, 'stop', 'TaskStop', { task_id: 'a1' }) + answer(2, 'stop', '{}', {});
  const again = user(1, 'Go on') + stop + call(3, 'b1', 'SendMessage', { to: 'a1', message: 'Go on' }) + resumed(4, 'b1', 'a1') + said(5, 'Waiting.');
  assert.equal(wait.ownWaitIn(ln(again))?.own, true, 'a stop before the helper came back counted for the run after it');
  assert.equal(wait.ownWaitIn(ln(again + note(90, 'a1', 'completed')))?.own, false, 'an end naming only the helper was not seen');
});

const ago = (h, s = 0) => new Date(Date.now() - h * 3600_000 + s * 1000).toISOString();
const turnsPast = (from) => { let t = ''; for (let i = 0; i < chat.TURNS_DEFAULT + 2; i += 1) t += user(from + i * 2, `Turn ${i}`) + said(from + 1 + i * 2, 'ok') + end(from + 1 + i * 2); return t; };
const wfLaunch = (when, id, task, name) => line({ type: 'assistant', timestamp: when, message: { content: [{ type: 'tool_use', id, name: 'Workflow', input: { script: 'x' } }] } })
  + line({ type: 'user', timestamp: when, toolUseResult: { status: 'async_launched', taskId: task, summary: name }, message: { content: [{ type: 'tool_result', tool_use_id: id, content: `Workflow launched in background. Task ID: ${task}` }] } });

test('a workflow or a command still in the background in a turn past the shown ones is said', async () => {
  const start = user(1, 'Go') + wfLaunch(at(2), 'w1', 'wf1', 'Audit of the board')
    + call(3, 'c1', 'Bash', { command: 'npm test', description: 'Run the suite', run_in_background: true }) + answer(3, 'c1', 'Command running in background with ID: b1.') + end(4);
  const c = await chat.transcriptChat(session(start + turnsPast(10)));
  assert.ok(!tools(c).some((i) => i.tool === 'Workflow'), 'the turn is past the shown ones');
  assert.deepEqual(c.going?.map((i) => i.text).sort(), ['Audit of the board', 'Run the suite'], 'the chat said «in the background» over an empty list');
  const done = await chat.transcriptChat(session(start + note(5, 'wf1', 'completed', 'w1') + turnsPast(10)));
  assert.deepEqual(done.going?.map((i) => i.text), ['Run the suite'], 'a workflow that ended is still said');
  // launched three hours ago and never heard of — Claude is not counted waiting for it either (OWN_WAIT_MAX_MS)
  const old = user(1, 'Go').replace(at(1), ago(3)) + wfLaunch(ago(3, 1), 'w1', 'wf1', 'Audit of the board') + end(5).replace(at(5), ago(3, 2));
  assert.equal((await chat.transcriptChat(session(old + turnsPast(10)))).going, undefined, 'work silent for hours is said to run');
});

test('a helper of the shown turns with no end and no word for hours is not in the background for ever', async () => {
  const text = user(1, 'Go').replace(at(1), ago(30)) + call(2, 'h1', 'Agent', { description: 'Gone helper', prompt: 'x' }).replace(at(2), ago(30))
    + launched(3, 'h1', 'a1').replace(at(3), ago(30)) + end(4).replace(at(4), ago(30));
  let c = await chat.transcriptChat(session(text, { a1: ['h1', sideAt(ago(29), 'Bash', 'Last step')] }));
  assert.deepEqual([agent(c).running, agent(c).lost], [false, true], 'a helper silent for a day still runs');
  assert.equal(agent(c).ms, undefined, 'it read as ended');
  // the same, with a line of its own a minute ago: it runs
  c = await chat.transcriptChat(session(text, { a1: ['h1', sideNow('Still at it')] }));
  assert.deepEqual([agent(c).running, agent(c).lost], [true, undefined]);
});

test('the page counts a SendMessage and a workflow at work as helpers', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = (await import('node:vm')).default;
  const src = readFileSync(new URL('../public/js/chat.js', import.meta.url), 'utf8');
  const at0 = (head) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return i; };
  const take = (head) => { const i = at0(head); return src.slice(i, src.indexOf(head.startsWith('export function') ? '\n}\n' : '\n', i) + (head.startsWith('export function') ? 3 : 1)); };
  const box = {};
  vm.createContext(box);
  vm.runInContext(`${take('const HELPER_TOOLS')}${take('const isHelper')}${take('const goingSteps')}${take('export function running').replace('export ', '')}\nthis.running = running;`, box);
  const d = { going: [{ kind: 'tool', tool: 'Workflow', running: true }], turns: [{ items: [{ kind: 'tool', tool: 'SendMessage', running: true }, { kind: 'tool', tool: 'Bash', running: true }, { kind: 'tool', tool: 'Agent', running: false }] }] };
  assert.deepEqual({ ...box.running(d) }, { helpers: 2, commands: 1 }, 'a helper brought back or a workflow counted as a command');
});

test('a step with no word for over 2 h says so on the page, in both languages (CK-959)', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = (await import('node:vm')).default;
  const src = readFileSync(new URL('../public/js/chat.js', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const open = core.indexOf('const I18N_RU = ') + 'const I18N_RU = '.length;
  const RU = new Function(`return (${core.slice(open, core.indexOf('\n};', open) + 2)})`)();
  const take = (head, end = '\n}\n') => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf(end, i) + end.length); };
  const rowWith = (tr) => {
    const box = { tr, esc: String, ic: () => '', plural: (n, a, b) => (n === 1 ? a : b), dur: () => '', timesWords: () => '', TIMES_TITLE: '' };
    vm.createContext(box);
    vm.runInContext(`${take('const STEP_KIND = {', '\n};\n')}${take('function clockOf(')}${take('function stepRow(')}\nthis.row = stepRow;`, box);
    return box.row;
  };
  const lost = { kind: 'tool', tool: 'Agent', text: 'Check the app', running: false, lost: true, helper: { steps: 3 } };
  const en = rowWith((s) => s);
  assert.match(en(lost), /class="chat-bg">no word from it for over 2 h</, 'a helper gone silent reads as ended');
  assert.doesNotMatch(en({ ...lost, lost: undefined, ms: 5000 }), /no word from it/, 'an ended helper reads as lost');
  assert.doesNotMatch(en({ ...lost, running: true, lost: undefined, at: new Date().toISOString() }), /no word from it/, 'a running helper reads as lost');
  const ru = rowWith((s) => (Object.hasOwn(RU, s) ? RU[s] : `MISSING<${s}>`))(lost);
  assert.doesNotMatch(ru, /MISSING</, `words with no translation: ${ru}`);
  const words = RU['no word from it for over 2 h'];
  assert.ok(words && ru.includes(words) && /[\u0400-\u04ff]/.test(words), 'the Russian chat says it in English');
});

// stretch a run its notification already ended
test('a task_status record ends a running helper, and a late one leaves an ended run as it was', async () => {
  const status = (s, agent, st) => line({ type: 'attachment', timestamp: at(s), attachment: { type: 'task_status', taskId: agent, taskType: 'local_agent', status: st } });
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + launched(3, 'h1', 'a1') + said(4, 'Waiting.') + end(5);
  let c = await chat.transcriptChat(session(start + status(40, 'a1', 'completed'), { a1: ['h1', side(6, 'Bash', 'Open the page')] }));
  assert.equal(agent(c).running, false, 'task_status completed did not end the helper');
  assert.equal(agent(c).ms, 38_000);
  c = await chat.transcriptChat(session(start + status(40, 'a1', 'running'), { a1: ['h1', side(6, 'Bash', 'Open the page')] }));
  assert.equal(agent(c).running, true, 'a running status ended the helper');
  c = await chat.transcriptChat(session(start + note(20, 'a1', 'completed', 'h1') + status(900, 'a1', 'completed'), { a1: ['h1', side(6, 'Bash', 'Open the page')] }));
  assert.equal(agent(c).ms, 18_000, 'a late record stretched the run');
});

const interim = (s, agent, id) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: `<task-notification>\n<task-id>${agent}</task-id>\n${id ? `<tool-use-id>${id}</tool-use-id>\n` : ''}<status>completed</status>\n<summary>Agent "x" is waiting on its own background work</summary>\n<note>This agent stopped with background work of its own still running; the result below may be interim.</note>\n</task-notification>` });
const lines = (text) => text.split('\n').filter(Boolean);
test('an interim notification of a helper does not end it in the chat, as it does not for the card', async () => {
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + launched(3, 'h1', 'a1') + said(4, 'Waiting.') + end(5)
    + interim(30, 'a1', 'h1') + said(31, 'It waits for its run; waiting for its report.') + end(32);
  const helpers = { a1: ['h1', side(6, 'Bash', 'Open the page')] };
  let c = await chat.transcriptChat(session(start, helpers));
  assert.equal(wait.ownWaitIn(lines(start))?.own, true);
  assert.equal(agent(c).running, true, 'the chat showed the helper ended on its interim notification');
  assert.equal(agent(c).ms, undefined);
  c = await chat.transcriptChat(session(start + note(90, 'a1', 'completed', 'h1'), helpers));
  assert.equal(agent(c).running, false, 'the final notification did not end the helper');
  assert.equal(agent(c).ms, 88_000);
  // the interim one next to the final one of another helper in one line: each counts for its own
  const two = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(40), content: JSON.parse(interim(40, 'a1', 'h1')).content + '\n' + JSON.parse(note(40, 'a2', 'completed', 'h2')).content });
  c = await chat.transcriptChat(session(user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'x', prompt: 'x' }) + launched(3, 'h1', 'a1')
    + call(4, 'h2', 'Agent', { description: 'y', prompt: 'y' }) + launched(5, 'h2', 'a2') + end(6) + two, helpers));
  assert.deepEqual(tools(c).map((t) => t.running), [true, false]);
});

test('a refused background step is a failed step in the chat, not background work', async () => {
  const refused = line({ type: 'user', timestamp: at(3), toolUseResult: 'Error: Permission for this action was denied', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'Permission for this action was denied by the Claude Code auto mode classifier.' }] } });
  const text = user(1, 'Ship it') + call(2, 'b1', 'Bash', { command: 'sh deploy.sh', run_in_background: true }) + refused + said(4, 'The check stopped it.') + end(5);
  assert.equal(wait.ownWaitIn(lines(text))?.own, false);
  const [step] = tools(await chat.transcriptChat(session(text)));
  assert.equal(step.bg, undefined, 'a launch that never ran was drawn as background work');
  assert.equal(step.running, false);
  assert.equal(step.error, true);
  assert.equal(step.ms, 1000);
});

test('a launch naming no work learns it from the interim notification, and its end by the work alone counts', async () => {
  const bare = (s, id) => answer(s, id, 'Async agent launched successfully.', { isAsync: true, status: 'async_launched', description: 'x' });
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + bare(3, 'h1') + said(4, 'Waiting.') + end(5)
    + interim(30, 'a1', 'h1') + said(31, 'Waiting for its report.') + end(32);
  const ended = start + note(90, 'a1', 'completed');
  const helpers = { a1: ['h1', side(6, 'Bash', 'Open the page')] };
  assert.equal(agent(await chat.transcriptChat(session(start, helpers))).running, true);
  assert.equal(wait.ownWaitIn(lines(start))?.own, true);
  assert.equal(agent(await chat.transcriptChat(session(ended, helpers))).running, false, 'the chat missed the end naming only the work');
  assert.equal(wait.ownWaitIn(lines(ended))?.own, false, 'the card held the helper at work for two hours');
});

const handBack = (agent, words = 'done') => `<agent-message from="${agent}">\n[Subagent hand-back] The text below is the final report of a subagent.\n  The report follows:\n  ${words}\n</agent-message>`;
const peerOf = (agent, { name = agent } = {}) => ({ kind: 'peer', from: name, senderTaskId: agent, body: '[Subagent hand-back] The text below is the final report of a subagent.' });
// how Claude Code hands a report in: announced in the queue (no origin, as the person's queued words), then delivered —
// a meta line of the user or a command queued while Claude worked — with its origin
const announced = (s, agent) => line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: handBack(agent) });
const backAt = (s, agent, o) => announced(s, agent) + line({ type: 'user', isMeta: true, timestamp: at(s), origin: peerOf(agent, o), message: { role: 'user', content: `Another Claude session sent a message:\n${handBack(agent)}` } });
const queuedBack = (s, agent, o) => announced(s, agent) + line({ type: 'attachment', timestamp: at(s), attachment: { type: 'queued_command', prompt: handBack(agent), commandMode: 'prompt', origin: peerOf(agent, o) } });
const oneHelper = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + launched(3, 'h1', 'a1') + said(4, 'Waiting.') + end(5);
const helperA1 = { a1: ['h1', side(6, 'Bash', 'Open the page')] };
const endsFor = async (text, helpers = helperA1) => ({ card: wait.ownWaitIn(lines(text))?.own === false, chat: tools(await chat.transcriptChat(session(text, helpers))).map((t) => !t.running) });

test('a report handed back ends a helper in the chat as for the card, though an interim notification follows it', async () => {
  const text = oneHelper + backAt(30, 'a1') + said(31, 'Read its report.') + end(32) + interim(40, 'a1', 'h1') + said(41, 'Its own check runs on.') + end(42);
  assert.equal(wait.ownWaitIn(lines(text))?.own, false);
  const c = await chat.transcriptChat(session(text, helperA1));
  assert.equal(agent(c).running, false, 'the chat held the helper at work after its report');
  assert.equal(agent(c).ms, 28_000);
  // a report after the final notification does not move the end
  assert.equal(agent(await chat.transcriptChat(session(oneHelper + note(20, 'a1', 'completed', 'h1') + backAt(30, 'a1'), helperA1))).ms, 18_000);
  // delivered as a command queued while Claude worked, the same
  assert.deepEqual(await endsFor(oneHelper + queuedBack(30, 'a1')), { card: true, chat: [true] }, 'a report queued while Claude worked did not end its helper');
  // the harness's notes before the frame line in `body` (a helper that read others' content), told by `handback: true`
  const notedOrigin = { kind: 'peer', from: 'a1', senderTaskId: 'a1', body: '  <artifact-content-authored-by-others/>\n  This agent read Artifact content.\n[Subagent hand-back] The text below…' };
  const noted = line({ type: 'user', isMeta: true, timestamp: at(30), origin: notedOrigin, message: { role: 'user', content: `Another Claude session sent a message:\n${handBack('a1')}` } });
  assert.deepEqual(await endsFor(oneHelper + noted), { card: true, chat: [true] }, 'a report with notes before its frame did not end its helper');
  const flagged = line({ type: 'user', isMeta: true, timestamp: at(30), origin: { kind: 'peer', senderTaskId: 'a1', body: '  notes', handback: true }, message: { role: 'user', content: 'x' } });
  assert.deepEqual(await endsFor(oneHelper + flagged), { card: true, chat: [true] }, 'a report flagged handback did not end its helper');
  // a forked skill signs its report with its name; the work is senderTaskId
  assert.deepEqual(await endsFor(oneHelper + backAt(30, 'a1', { name: 'code-review' })), { card: true, chat: [true] }, 'a report signed by name did not end its helper');
});

test('only a delivered report ends a helper: its announcement, quotes and the person\'s words end nobody', async () => {
  // the announcement alone — the person's queued words come so too
  assert.deepEqual(await endsFor(oneHelper + announced(30, 'a1')), { card: false, chat: [false] }, 'the queue\'s announcement ended the helper');
  // a helper at work writes a message quoting a report (bodies of messages are not indented)
  const midWork = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(30), content: '<agent-message from="a2">\nfound in the log:\n</agent-message>\n<agent-message from="a1">\n[Subagent hand-back] old\n</agent-message>' });
  assert.deepEqual(await endsFor(oneHelper + midWork), { card: false, chat: [false] }, 'a quote in a helper\'s message ended a helper');
  // another helper's result quotes a report of a1 at column zero
  const quoted = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(40), content: '<task-notification>\n<task-id>a3</task-id>\n<status>completed</status>\n<result>had:\n</task-notification>\n<agent-message from="a1">\n[Subagent hand-back] old</result>\n</task-notification>' });
  assert.deepEqual(await endsFor(oneHelper + quoted), { card: false, chat: [false] }, 'a quote in a notification\'s result ended a helper');
  // the person pastes a report: in their words, in words queued while Claude worked — shown as theirs, the helper runs on
  const pasted = oneHelper + user(30, `look at this:\n${handBack('a1')}`);
  assert.deepEqual(await endsFor(pasted), { card: false, chat: [false] }, 'the person\'s pasted words ended the helper');
  const c = await chat.transcriptChat(session(pasted, helperA1));
  assert.ok(c.turns.some((t) => t.user?.startsWith('look at this:')), 'the person\'s words were lost from the chat');
  const queued = line({ type: 'attachment', timestamp: at(30), attachment: { type: 'queued_command', prompt: handBack('a1'), origin: { kind: 'human' } } });
  assert.deepEqual(await endsFor(oneHelper + queued), { card: false, chat: [false] }, 'the person\'s queued words ended the helper');
});

test('one notification block naming several works ends each of them in the chat', async () => {
  const many = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(40), content: '<task-notification>\n<task-id>a1</task-id>\n<task-id>a2</task-id>\n<status>killed</status>\n<summary>2 background agents didn\'t finish before the previous session ended</summary>\n</task-notification>' });
  const c = await chat.transcriptChat(session(user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'x', prompt: 'x' }) + launched(3, 'h1', 'a1')
    + call(4, 'h2', 'Agent', { description: 'y', prompt: 'y' }) + launched(5, 'h2', 'a2') + end(6) + many));
  assert.deepEqual(tools(c).map((t) => t.running), [false, false], 'the second work a block names was left at work');
});

test('a launch naming no work takes the report handed back before the interim notification named it', async () => {
  const bare = (s, id) => answer(s, id, 'Async agent launched successfully.', { isAsync: true, status: 'async_launched', description: 'x' });
  const start = user(1, 'Go') + call(2, 'h1', 'Agent', { description: 'Check the app', prompt: 'x' }) + bare(3, 'h1') + said(4, 'Waiting.') + end(5);
  const text = start + backAt(30, 'a1') + said(31, 'Read its report.') + end(32) + interim(40, 'a1', 'h1') + said(41, 'Its own check runs on.') + end(42);
  assert.equal(wait.ownWaitIn(lines(text))?.own, false, 'the card held a helper whose report came before its name');
  const c = await chat.transcriptChat(session(text, helperA1));
  assert.equal(agent(c).running, false, 'the chat held a helper whose report came before its name');
  assert.equal(agent(c).ms, 28_000);
});

test('a report taken from the queue minutes later ends its run when it was handed back', async () => {
  // announced at 30 s while Claude was busy; Claude took it at 300 s
  const late = (s, at2, agent, how) => announced(s, agent) + (how === 'meta'
    ? line({ type: 'user', isMeta: true, timestamp: at(at2), origin: peerOf(agent), message: { role: 'user', content: `Another Claude session sent a message:\n${handBack(agent)}` } })
    : line({ type: 'attachment', timestamp: at(at2), attachment: { type: 'queued_command', timestamp: at(s), prompt: handBack(agent), origin: peerOf(agent) } }));
  for (const how of ['meta', 'queued']) {
    const c = await chat.transcriptChat(session(oneHelper + late(30, 300, 'a1', how), helperA1));
    assert.equal(agent(c).running, false);
    assert.equal(agent(c).ms, 28_000, `the helper's time ran on to the moment Claude took its report (${how})`);
  }
  // a forked skill is announced by its name, so the queued command's own moment says when it was handed back
  const named = line({ type: 'queue-operation', operation: 'enqueue', timestamp: at(30), content: handBack('code-review') })
    + line({ type: 'attachment', timestamp: at(300), attachment: { type: 'queued_command', timestamp: at(30), prompt: handBack('code-review'), origin: peerOf('a1', { name: 'code-review' }) } });
  assert.equal(agent(await chat.transcriptChat(session(oneHelper + named, helperA1))).ms, 28_000, 'a report signed by name ran on to the moment Claude took it');
});

// fourth review of the acceptance fix, on real shapes: the helper's own report line, a final notification an hour later,
// and an old report delivered after the helper was brought back
test('a report ends its run for good: not its own line written just after, not a late notification, not before a revival', async () => {
  // the helper writes its report 300 ms after handing it back, a minute ago: that is no wake
  const nearNow = (s) => new Date(T0 + s * 1000).toISOString();
  const fresh = { a1: ['h1', side(6, 'Bash', 'Open the page') + sideAt(nearNow(3540.3), 'Bash', 'its report')] };
  const c = await chat.transcriptChat(session(oneHelper + backAt(3540, 'a1') + interim(3541, 'a1', 'h1'), fresh));
  assert.equal(agent(c).running, false, 'the helper\'s own report line read as a wake');
  // its own work done an hour later, the final notification keeps the time of the report
  const late = await chat.transcriptChat(session(oneHelper + backAt(30, 'a1') + interim(40, 'a1', 'h1') + note(3000, 'a1', 'completed', 'h1'), helperA1));
  assert.equal(agent(late).running, false);
  assert.equal(agent(late).ms, 28_000, 'the final notification after the report moved the run\'s time');
  // handed back at 30 while Claude was busy, the helper brought back at 40, the old report taken from the queue at 45
  const revived = oneHelper + announced(30, 'a1') + call(39, 's1', 'SendMessage', { to: 'a1', message: 'one more' }) + resumed(40, 's1', 'a1')
    + line({ type: 'attachment', timestamp: at(45), attachment: { type: 'queued_command', timestamp: at(30), prompt: handBack('a1'), origin: peerOf('a1') } });
  assert.equal(agent(await chat.transcriptChat(session(revived, helperA1))).running, true, 'an old report ended the run of a helper brought back');
});
