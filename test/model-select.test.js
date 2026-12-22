import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { MODELS, startModel } from '../public/js/chat-models.js';

const read = (f) => readFileSync(new URL(`../public/js/${f}`, import.meta.url), 'utf8');
const RESUME = '44444444-4444-4444-8444-444444444444';
let app; let tmp; let db; let P; let run;
before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'kb-model-'));
  process.env.KB_DATA_DIR = join(tmp, 'data');
  process.env.KB_LAUNCH_DRYRUN = '1';
  process.env.KB_CLAUDE_BIN = '/usr/bin/true';
  mkdirSync(join(tmp, 'site'));
  ({ db } = await import('../src/db.js'));
  P = await import('../src/profiles.js');
  run = await import('../src/epic-run.js');
  app = Fastify();
  await app.register((await import('../src/routes/system.js')).default);
  await app.register((await import('../src/routes/automations.js')).default);
  await app.ready();
  db.prepare("INSERT INTO projects (slug, name, prefix, path) VALUES ('site', 'Site', 'SIT', ?)").run(join(tmp, 'site'));
});
after(async () => { await app?.close(); db?.close(); rmSync(tmp, { recursive: true, force: true }); });
const post = (payload) => app.inject({ method: 'POST', url: '/api/launch', payload: { project: 'site', ...payload } });
const modelOf = (r) => { assert.equal(r.statusCode, 200, r.body); const a = r.json().args; const i = a.indexOf('--model'); return i < 0 ? null : a[i + 1]; };

test('the picked model goes to Claude inside the board and in the Terminal; none picked — no flag', async () => {
  assert.equal(modelOf(await post({ mode: 'board', text: 'Do it', model: 'claude-opus-5-6' })), 'claude-opus-5-6');
  assert.equal(modelOf(await post({ mode: 'board', text: 'Do it' })), null);
  const line = async (b) => { const r = await post({ mode: 'terminal', text: 'Do it', ...b }); assert.equal(r.statusCode, 200, r.body); return r.json().args.join(' '); };
  assert.match(await line({ model: 'claude-opus-5-6' }), /--model 'claude-opus-5-6' /);
  assert.ok(!(await line({})).includes('--model'));
  for (const mode of ['board', 'terminal']) {
    for (const model of ['--dangerously-skip-permissions', 'a b', '$(id)', '', 7, null]) assert.equal((await post({ mode, text: 'Do it', model })).statusCode, 400, `${mode} took the model ${model}`);
    assert.equal((await post({ mode, resume: RESUME, model: 'claude-opus-5-6' })).statusCode, 400, `${mode}: a continued session was moved to another model`);
  }
  assert.equal((await post({ mode: 'desktop', text: 'Do it', model: 'claude-opus-5-6' })).statusCode, 400);
});

test('a launch profile that settles the model keeps its word, any other takes the picked one', () => {
  const p = (model, env = {}) => ({ model, env: JSON.stringify(env) });
  assert.equal(P.modelFor(null, 'claude-opus-5-6'), 'claude-opus-5-6');
  assert.equal(P.modelFor(p(''), 'claude-opus-5-6'), 'claude-opus-5-6', 'a profile of servers only lost the picked model');
  assert.equal(P.modelFor(p('claude-haiku-5-5'), 'claude-opus-5-6'), 'claude-haiku-5-5');
  for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_MODEL', 'CLAUDE_CODE_USE_BEDROCK']) assert.equal(P.modelFor(p('', { [k]: 'x' }), 'claude-opus-5-6'), null, k);
  assert.equal(P.modelFor(null, undefined), null);
});

test('the board profile without a model starts on the picked one, with a model — on its own', async () => {
  const id = db.prepare("INSERT INTO launch_profiles (name, model, effort, env) VALUES ('Light', '', '', '{}')").run().lastInsertRowid;
  P.setDefaultProfile(Number(id));
  const both = async () => [modelOf(await post({ mode: 'board', text: 'x', model: 'claude-opus-5-6' })), (await post({ mode: 'terminal', text: 'x', model: 'claude-opus-5-6' })).json().args.join(' ').match(/--model '([^']+)'/)?.[1]];
  assert.deepEqual(await both(), ['claude-opus-5-6', 'claude-opus-5-6']);
  db.prepare("UPDATE launch_profiles SET model = 'claude-haiku-5-5' WHERE id = ?").run(id);
  assert.deepEqual(await both(), ['claude-haiku-5-5', 'claude-haiku-5-5']);
  P.setDefaultProfile(null);
});

test('an epic batch and an automation take a model; the board going on with cut work does not', async () => {
  const words = { run: 'r', doTask: 'd', epic: 'e' };
  assert.equal(run.runProblem({ words, launch: { model: 'claude-opus-5-6' } }), null);
  assert.equal(run.runProblem({ words, launch: { model: '-x' } }).field, 'launch');
  const { extrasProblem, ruleProblem } = await import('../src/automations.js');
  assert.match(extrasProblem({ resume: true, launch: { model: 'claude-opus-5-6' } }), /launch\.model/, 'every resume by the board would be refused');
  if (ruleProblem) assert.match(ruleProblem({ project: 'site', words, launch: { model: '-x' } }) || '', /launch\.model|words/);
});

test('the page: the select shows and stores the choice, every new start sends it, Continue does not', () => {
  const line = read('settings.js').split('\n').find((l) => l.includes("buildSelect($('sel-model')"));
  assert.ok(line, 'the model select is gone from Settings');
  assert.match(line, /value: startModel\(getSetting\('model'\)\) \|\| ''/);
  assert.match(line, /\.\.\.MODELS\.map\(/);
  assert.match(line, /onChange: \(v\) => setSetting\('model', v\)/);
  assert.deepEqual([MODELS[0].id, 'claude-gone-1', '', undefined].map(startModel), [MODELS[0].id, undefined, undefined, undefined]);
  const sse = read('sse.js');
  assert.match(sse, /const model = startModel\(getSetting\('model'\)\)/);
  assert.match(sse, /mode, text, [^\n]*\bmodel, permission/, 'a start inside the board does not send the model');
  assert.match(sse, /model: mode === 'terminal' \? model : undefined/);
  const from = sse.indexOf('export async function resumeOnBoard(');
  assert.ok(from > 0 && !/startModel/.test(sse.slice(from, sse.indexOf('\n}\n', from))), 'Continue moves a session to another model');
  for (const f of ['epic.js', 'automations.js', 'drawer.js']) assert.match(read(f), /model: startModel\(getSetting\('model'\)\)/, f);
});
