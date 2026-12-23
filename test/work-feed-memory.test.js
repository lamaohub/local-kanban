// keeps the whole string behind it — 400 characters of a result held the command's whole output. 24 transcripts are kept,
// and pm2 restarts the board at 512 MB.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const SID = '12345678-1234-4234-8234-1234567890ab';
const STEPS = 300;
let tmp, db, feed;
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
const heapMB = () => { for (let i = 0; i < 4; i++) gc(); return process.memoryUsage().heapUsed / 1e6; };

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-feed-mem-'));
  Object.assign(process.env, { KB_DATA_DIR: join(tmp, 'data'), KB_CLAUDE_DIR: join(tmp, 'claude') });
  const dir = join(tmp, 'claude', 'projects', '-mem');
  mkdirSync(dir, { recursive: true });
  const at = (i) => new Date(Date.parse('2026-01-02T00:00:00Z') + i * 1000).toISOString();
  const line = (i, type, content) => `${JSON.stringify({ type, timestamp: at(i), message: { role: type, content } })}\n`;
  const out = [line(0, 'user', 'do it')];
  for (let i = 0; i < STEPS; i++) {
    const ask = i === 7;
    out.push(line(i * 2 + 1, 'assistant', [{ type: 'tool_use', id: `t${i}`, name: ask ? 'AskUserQuestion' : 'Bash', input: ask ? { questions: [{ question: 'Which?' }] } : { command: `x ${'y'.repeat(20_000)}` } }]));
    out.push(line(i * 2 + 2, 'user', [{ type: 'tool_result', tool_use_id: `t${i}`, content: ask ? 'the second one' : `${i} ${'a line of the output '.repeat(4000)}` }]));
  }
  writeFileSync(join(dir, `${SID}.jsonl`), out.join(''));
  ({ db } = await import('../src/db.js'));
  feed = await import('../src/work-feed.js');
  db.exec(`INSERT INTO projects (id, slug, prefix, name, next_task_no) VALUES (1, 'mem', 'MEM', 'mem', 2);
    INSERT INTO tasks (id, project_id, task_no, title, status) VALUES (1, 1, 1, 'T', 'doing');
    INSERT INTO task_sessions (task_id, session_id) VALUES (1, '${SID}');
    INSERT INTO task_events (task_id, status, session_id, created_at) VALUES (1, 'doing', '${SID}', '2026-01-01 00:00:00');`);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test('what the work feed keeps of a transcript is its clipped texts, not the outputs behind them', async () => {
  const was = heapMB();
  assert.equal((await feed.taskFeed(1, { count: true })).items_n, STEPS + 1);
  const kept = heapMB() - was;
  assert.ok(kept < 5, `a transcript of 30 MB left ${kept.toFixed(1)} MB in memory`);
  const { items } = await feed.taskFeed(1);
  assert.equal(items.find((i) => i.tool === 'AskUserQuestion').answer, 'the second one', 'the answer to a question is still shown');
  assert.equal(items.at(-1).text.length, 160);
  assert.equal(items.at(-1).ms, 1000);
});
