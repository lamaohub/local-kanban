// a minute at a time; a slow minute goes to the error log (at most once in LOG_EVERY_MS), «Health» shows the last minute,
// the worst of the hour and the slowest routes. The real hook on real routes, a fake histogram and clock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

let W;
before(async () => {
  process.env.KB_DATA_DIR = mkdtempSync(join(tmpdir(), 'kb-slow-'));
  W = await import('../src/slow-watch.js');
});
after(() => rmSync(process.env.KB_DATA_DIR, { recursive: true, force: true }));

const CALM = () => [1, 1, 1];
const fakeLoop = () => {
  let p95 = 0;
  return { set: (v) => { p95 = v; }, get count() { return 100; }, percentile: (q) => (q >= 95 ? p95 : p95 / 4) * 1e6, get max() { return p95 * 2e6; }, reset() {} };
};

test('answers are timed by route template, the event stream is not, and a slow minute is logged once in a while', async () => {
  let clock = 1_000_000;
  const logged = [];
  const loop = fakeLoop();
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: loop, loadavg: CALM });
  const app = Fastify();
  app.addHook('onResponse', watch.onResponse);
  let wait = 0;
  app.get('/api/tasks/:id/terminal', async () => { await new Promise((r) => { setTimeout(r, wait); }); return { ok: 1 }; });
  // as routes/events.js does it: the headers by raw.writeHead, the reply itself never learns the type (review)
  app.get('/api/events', (req, reply) => { reply.hijack(); reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream' }); reply.raw.end('data: x\n\n'); });
  app.get('/api/asks/:id/wait', async () => { await new Promise((r) => { setTimeout(r, 30); }); return { wait: true }; });
  await app.ready();
  await app.inject('/api/tasks/CK-1/terminal');
  await app.inject('/api/tasks/CK-2/terminal');
  await app.inject('/api/events');
  await app.inject('/api/asks/7/wait');
  // a stream that stayed open an hour is not a slow answer, whatever onResponse is told
  watch.onResponse({ method: 'GET', routeOptions: { url: '/api/events' } }, { elapsedTime: 3_600_000, getHeader: () => undefined });
  clock += W.WINDOW_MS;
  let win = watch.tick();
  assert.deepEqual(win.routes.map((r) => [r.route, r.n]), [['GET /api/tasks/:id/terminal', 2]], 'by template, the stream and the long poll left out');
  assert.equal(logged.length, 0, 'a quiet minute was logged');
  // a busy minute: the loop waited, a route answered slowly
  loop.set(W.LOOP_P95_MS + 50);
  wait = 30;
  await app.inject('/api/tasks/CK-3/terminal');
  clock += W.WINDOW_MS;
  win = watch.tick();
  assert.equal(logged.length, 1);
  assert.match(logged[0][2], /event loop waited 350 ms at p95/);
  assert.equal(logged[0][1], 'slow');
  // the next slow minute within LOG_EVERY_MS — not another record
  clock += W.WINDOW_MS;
  watch.tick();
  assert.equal(logged.length, 1, 'every slow minute was its own record');
  for (let m = 0; m < W.LOG_EVERY_MS / W.WINDOW_MS; m++) { clock += W.WINDOW_MS; watch.tick(); } // minute by minute, as the timer ticks
  assert.equal(logged.length, 2);
  const v = watch.view();
  assert.equal(v.slow, true);
  assert.equal(v.worst.loop.p95, W.LOOP_P95_MS + 50);
  assert.equal(v.slowest[0].route, 'GET /api/tasks/:id/terminal');
  assert.ok(v.slowest[0].max >= 25, `the slowest answer: ${v.slowest[0].max} ms`);
  await app.close();
});

test('an answer slower than ROUTE_SLOW_MS is named in the log; only an hour of minutes is kept', () => {
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: CALM });
  watch.onResponse({ method: 'GET', routeOptions: { url: '/api/now' } }, { elapsedTime: W.ROUTE_SLOW_MS + 1, getHeader: () => 'application/json' });
  clock += W.WINDOW_MS;
  watch.tick();
  assert.match(logged[0][2], /GET \/api\/now 2001 ms/);
  for (let i = 0; i < W.WINDOWS_KEPT + 5; i++) { clock += W.WINDOW_MS; watch.tick(); }
  assert.equal(watch.view().minutes, W.WINDOWS_KEPT);
  assert.equal(watch.view().slow, false, 'the last minute was quiet');
});

test('GET /api/health/load answers with what the watch of the process has seen', async () => {
  const app = Fastify();
  await app.register((await import('../src/routes/health.js')).default);
  const r = await app.inject('/api/health/load');
  assert.equal(r.statusCode, 200);
  const v = r.json();
  assert.equal(v.limits.loop_p95_ms, W.LOOP_P95_MS);
  assert.ok('last' in v && 'slowest' in v);
  await app.close();
});

test('the line of «Health» says the figures in words, the accent only for a slow minute, all of it in the dictionary', async () => {
  const { loadWords } = await import('../public/js/health-rules.js');
  const core = (await import('node:fs')).readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const said = [];
  const tr = (s) => { said.push(s); return s; };
  const fmtNum = (n, d) => Number(n).toFixed(d);
  assert.equal(loadWords(null, { tr, fmtNum }), null);
  assert.match(loadWords({ last: { loop: null } }, { tr, fmtNum }).text, /first figures in a minute/);
  const calm = loadWords({ minutes: 3, slow: false, last: { loop: { p95: 21 } }, worst: { loop: { p95: 80 } }, slowest: [{ route: 'GET /api/now', max: 300 }] }, { tr, fmtNum });
  assert.equal(calm.slow, false);
  assert.equal(calm.text, 'The board kept its work waiting up to 21 ms in the last minute; the worst minute of the hour — 80 ms.');
  assert.equal(calm.routes, '', 'an answer under a second is not named');
  const slow = loadWords({ minutes: 3, slow: true, last: { loop: { p95: 700 } }, worst: { loop: { p95: 900 } }, slowest: [{ route: 'GET /api/now', max: 4200 }] }, { tr, fmtNum });
  assert.equal(slow.slow, true);
  assert.match(slow.text, /error log/);
  assert.equal(slow.routes, 'Slowest answers this hour: GET /api/now 4.2 s');
  for (const s of new Set(said)) assert.ok(core.includes(`'${s}':`), `no Russian for «${s}»`);
});

// folders, the check of an update, the chat's wait for the field; and the hook of server.js, the guest's refusal and the
// unknown addresses stood unguarded
test('an answer long by design is timed but makes no minute slow; unknown addresses are not counted', async () => {
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: CALM });
  for (const k of ['GET /api/health', 'GET /api/update-check', 'POST /api/tasks/:id/chat', 'GET /api/tasks/:id/branch']) {
    const [method, url] = k.split(' ');
    watch.onResponse({ method, routeOptions: { url } }, { elapsedTime: W.ROUTE_SLOW_MS * 2, getHeader: () => 'application/json' });
  }
  const app = Fastify();
  app.addHook('onResponse', watch.onResponse);
  await app.ready();
  for (let i = 0; i < 50; i++) await app.inject(`/api/nothing-${i}?secret=${i}`);
  await app.close();
  clock += W.WINDOW_MS;
  const win = watch.tick();
  assert.equal(logged.length, 0, `a minute of answers long by design was logged: ${logged.map((l) => l[2])}`);
  assert.equal(watch.view().slow, false);
  assert.ok(win.routes.every((r) => r.waits), JSON.stringify(win.routes));
  assert.equal(win.answers, 4, 'the 404s of unknown addresses were counted');
  const { loadWords } = await import('../public/js/health-rules.js');
  const words = loadWords({ ...watch.view(), last: { ...watch.view().last, loop: { p95: 30 } } }, { tr: (x) => x, fmtNum: (n) => String(n) });
  assert.equal(words.routes, '', 'the line named an answer long by design as slow');
  for (const k of W.WAITS) assert.ok(!W.HELD_OPEN.has(k));
  // the routes named are the board's own templates
  const { readFileSync } = await import('node:fs');
  const src = ['health', 'system', 'chat', 'branch', 'voice', 'projects'].map((f) => readFileSync(new URL(`../src/routes/${f}.js`, import.meta.url), 'utf8')).join('\n');
  for (const k of W.WAITS) {
    const [method, url] = k.split(' ');
    assert.ok(src.includes(`app.${method.toLowerCase()}('${url}'`), `no route ${k}`);
  }
});

test('server.js times every answer with the watch, and a guest of the Wi-Fi does not read it', async () => {
  const { readFileSync } = await import('node:fs');
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(server, /addHook\('onResponse', slowWatch\.onResponse\)/);
  assert.match(server, /startSlowWatch\(\)/);
  const { ownerOnly } = await import('../src/share.js');
  assert.equal(ownerOnly('GET', '/api/health/load'), true);
});

// The audit of 14.11.2026: in the slow minutes everything answered slowly, the page's own files too, and the record could
// not tell a busy board from a busy Mac; nor where the 10–25 s of a chat's answer went
test('a slow minute says the load of the Mac and the board\'s share of a core, and the steps of its slowest answer', async () => {
  let clock = 5_000_000;
  let cpu = { user: 0, system: 0 };
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: () => [9.876, 5, 3], cores: 8,
    cpuUsage: (was) => (was ? { user: cpu.user - was.user, system: cpu.system - was.system } : { ...cpu }) });
  const app = Fastify();
  app.addHook('onResponse', watch.onResponse);
  let wait = 0;
  app.get('/api/tasks/:id/chat', async (req) => {
    await W.timed(req, 'sessions', Promise.resolve([]));
    await W.timed(req, 'terminal', new Promise((r) => { setTimeout(r, wait); }));
    await W.timed(req, 'screen', new Promise((r) => { setTimeout(r, 5); }));
    await W.timed(req, 'screen', new Promise((r) => { setTimeout(r, 5); }));
    return { ok: 1 };
  });
  await app.ready();
  wait = 2100;
  await app.inject('/api/tasks/CK-1/chat');
  wait = 0;
  await app.inject('/api/tasks/CK-2/chat'); // quicker: the steps kept are the slowest answer's
  cpu = { user: 15_000_000, system: 3_000_000 }; // 18 s of a core in a minute
  clock += 60_000;
  const win = watch.tick();
  assert.deepEqual(win.machine, { load: [9.88, 5, 3], cores: 8 });
  assert.equal(win.cpu, 30);
  const [route] = win.routes;
  assert.equal(route.route, 'GET /api/tasks/:id/chat');
  assert.ok(route.steps.terminal >= 2000 && route.steps.terminal < route.max + 1, JSON.stringify(route.steps));
  assert.ok(route.steps.screen >= 9, 'a step that came twice is summed');
  assert.equal(route.steps.sessions >= 0, true);
  assert.equal(logged.length, 1);
  assert.match(logged[0][2], /the Mac's load 9\.88 on 8 cores, the board took 30% of a core/);
  assert.match(logged[0][3], /"steps":\{"sessions":\d+,"terminal":\d+,"screen":\d+\}/);
  await app.close();
});

test('the chat and the terminal time their steps for the record', () => {
  for (const f of ['../src/routes/chat.js', '../src/routes/terminal.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.match(src, /await timed\(req, 'terminal', taskTerminal\(/, `${f} does not time its look at tmux`);
  }
});

// «GET /api/live 1018540 ms»), a Mac at a load of 30–290 on 10 cores, the marks of «shipped» asked for in the background
test('a minute the process stood still in, or on an overloaded Mac, is kept for «Health» but is not the board\'s error', () => {
  const cpu = { user: 0, system: 0 };
  const cpuUsage = (was) => (was ? { user: cpu.user - was.user, system: cpu.system - was.system } : { ...cpu });
  let max = 50;
  const loop = { get count() { return 100; }, percentile: () => 22e6, get max() { return max * 1e6; }, reset() {} };
  let load = [1, 1, 1];
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: loop, loadavg: () => load, cores: 10, cpuUsage });
  const slowAnswer = (took) => watch.onResponse({ method: 'GET', routeOptions: { url: '/api/live' } }, { elapsedTime: took, getHeader: () => 'application/json' });
  // the Mac slept: the timer of the minute fires 18 minutes later, the answer that spanned the sleep took as long
  slowAnswer(1_018_540); max = 1_065_152;
  clock += 1_095_000;
  let win = watch.tick();
  assert.equal(win.paused, true);
  assert.equal(logged.length, 0, 'the sleep of the Mac was written down as a slow board');
  assert.equal(watch.view().slow, false);
  assert.deepEqual(watch.view().slowest, [], 'the sleep stood in «Health» as the slowest answer of the hour');
  // stopped within the minute: one turn of the loop of 66 s, the board's CPU near zero (the record of 20.11)
  max = 66_706; slowAnswer(30_000);
  clock += 73_000;
  assert.equal(watch.tick().paused, true);
  assert.equal(logged.length, 0);
  // the same stall with the board's CPU behind it is the board's own: written down, named as one stall
  max = 6_333; slowAnswer(6_683);
  cpu.user += 40_000_000; // 40 s of the board's own CPU this minute
  clock += W.WINDOW_MS;
  win = watch.tick();
  assert.equal(win.paused, undefined);
  assert.equal(logged.length, 1, 'a board busy for seconds was not logged');
  assert.match(logged[0][2], /stood still once for 6333 ms/);
  // an overloaded Mac (the record of 04.12: load 272 on 10 cores, the board at 4 % of a core)
  max = 50; load = [272.3, 200, 150];
  const minutes = (n) => { let w; for (let m = 0; m < n; m++) { clock += W.WINDOW_MS; w = watch.tick(); } return w; };
  minutes(W.LOG_EVERY_MS / W.WINDOW_MS - 1);
  slowAnswer(24_731);
  win = minutes(1);
  assert.equal(win.mac_busy, true);
  assert.equal(logged.length, 1, 'an overloaded Mac was written down as a slow board');
  const v = watch.view();
  assert.equal(v.slow, false);
  assert.equal(v.mac_busy, true);
  assert.equal(v.slowest[0].max, 24_731, 'the hour still shows what the overload did');
  // just under the line it is the board's again
  load = [W.MAC_BUSY_PER_CORE * 10 - 0.1, 1, 1];
  minutes(W.LOG_EVERY_MS / W.WINDOW_MS - 1);
  slowAnswer(2500);
  minutes(1);
  assert.equal(logged.length, 2);
});

test('the marks of «shipped» are long by design: asked for in the background, they make no minute slow', () => {
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: CALM });
  watch.onResponse({ method: 'GET', routeOptions: { url: '/api/shipped' } }, { elapsedTime: 27_157, getHeader: () => 'application/json' });
  clock += W.WINDOW_MS;
  const win = watch.tick();
  assert.equal(win.routes[0].waits, true);
  assert.equal(logged.length, 0);
  // and the page does ask for them quietly — if it waited on them, they would not be a background mark
  const board = readFileSync(new URL('../public/js/board.js', import.meta.url), 'utf8');
  assert.match(board, /api\('GET', `\/api\/shipped[^\n]*\{ quiet: true \}\)/);
});

test('«Health» says an overloaded Mac in words, in the dictionary, without the accent of a slow board', async () => {
  const { loadWords } = await import('../public/js/health-rules.js');
  const core = readFileSync(new URL('../public/js/core.js', import.meta.url), 'utf8');
  const said = [];
  const tr = (s) => { said.push(s); return s; };
  const w = loadWords({ minutes: 2, slow: false, mac_busy: true, last: { loop: { p95: 22 }, machine: { load: [272.3, 1, 1], cores: 10 } }, slowest: [] }, { tr, fmtNum: (n, d) => Number(n).toFixed(d) });
  assert.equal(w.slow, false);
  assert.match(w.text, /The Mac is overloaded \(load 272 on 10 cores\)/);
  for (const s of new Set(said)) assert.ok(core.includes(`'${s}':`), `no Russian for «${s}»`);
});

test('a stood-still minute at its edges: the board\'s CPU, exactly PAUSE_MS, a late minute alone, a load of exactly 3 a core', () => {
  const cpu = { user: 0, system: 0 };
  const cpuUsage = (was) => (was ? { user: cpu.user - was.user, system: cpu.system - was.system } : { ...cpu });
  let max = 50, p95 = 22;
  const loop = { get count() { return 100; }, percentile: () => p95 * 1e6, get max() { return max * 1e6; }, reset() {} };
  let load = [1, 1, 1];
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: loop, loadavg: () => load, cores: 10, cpuUsage });
  const minute = (extra = 0) => { clock += W.WINDOW_MS + extra; return watch.tick(); };
  const calm = () => { max = 50; p95 = 22; for (let m = 0; m < W.LOG_EVERY_MS / W.WINDOW_MS; m++) minute(); };
  // a stall past PAUSE_MS the board's own CPU explains is the board's: not paused, written down
  max = 12_000; p95 = 400; cpu.user += 30_000_000;
  let win = minute();
  assert.equal(win.paused, undefined, 'a board that worked for its stall was read as asleep');
  assert.equal(logged.length, 1);
  // exactly PAUSE_MS with no CPU behind it is a pause
  calm();
  max = W.PAUSE_MS; p95 = 900; // the highest p95 of the hour: were a slept minute counted, it would be the worst
  win = minute();
  const sleptAt = win.at;
  assert.equal(win.paused, true, 'a stall of exactly PAUSE_MS was not a pause');
  assert.equal(logged.length, 1);
  // the minute itself coming PAUSE_MS late (the timer of a Mac asleep), the loop calm: a pause, and its answers are not slow
  calm();
  watch.onResponse({ method: 'GET', routeOptions: { url: '/api/now' } }, { elapsedTime: 4000, getHeader: () => 'application/json' });
  win = minute(W.PAUSE_MS);
  assert.equal(win.paused, true, 'a minute late by PAUSE_MS was not a pause');
  assert.equal(logged.length, 1);
  // the worst minute of the hour is never a slept one
  assert.notEqual(watch.view().worst?.at, sleptAt, 'the worst minute of the hour was a slept one');
  // a load of exactly MAC_BUSY_PER_CORE a core is an overloaded Mac
  calm();
  load = [W.MAC_BUSY_PER_CORE * 10, 1, 1];
  p95 = 400;
  win = minute();
  assert.equal(win.mac_busy, true, 'a load of exactly 3 a core was not overloaded');
  assert.equal(logged.length, 1);
});

test('an answer that waited through the sleep and lands in the minute after it is not the board\'s slowness', () => {
  let clock = 0;
  const logged = [];
  const cpu = { user: 0, system: 0 };
  const cpuUsage = (was) => (was ? { user: cpu.user - was.user, system: cpu.system - was.system } : { ...cpu });
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: CALM, cpuUsage });
  const answer = (took) => watch.onResponse({ method: 'POST', routeOptions: { url: '/api/projects/ssh-check' } }, { elapsedTime: took, getHeader: () => 'application/json' });
  clock += W.WINDOW_MS;
  watch.tick();
  // the Mac sleeps 15 minutes with an ssh-check under way; the timer of the minute fires first at the wake
  clock += 15 * W.WINDOW_MS;
  assert.equal(watch.tick().paused, true);
  // then the child answers: the request began before the sleep
  clock += 200;
  answer(15 * W.WINDOW_MS + 300);
  clock += W.WINDOW_MS - 200;
  let win = watch.tick();
  assert.equal(win.paused, undefined);
  assert.equal(win.slept, 1, 'the answer that slept was not counted as slept');
  assert.deepEqual(win.routes, [], 'the answer that slept stood as the route\'s time');
  assert.equal(logged.length, 0, 'the sleep was written down as a slow board in the minute after it');
  assert.equal(watch.view().slow, false);
  // slept through, but slow after the wake as well: the part after the wake is the board's, and it is written down
  clock += 200;
  watch.tick(); // the next minute: nothing in it
  clock += 9_000;
  assert.equal(watch.tick().paused, undefined);
  clock += 15 * W.WINDOW_MS; // another sleep
  assert.equal(watch.tick().paused, true);
  const wake = clock;
  clock += 6_000;
  answer(15 * W.WINDOW_MS + 6_500); // began before this sleep, came 6 s after the wake
  clock = wake + W.WINDOW_MS;
  win = watch.tick();
  assert.equal(win.slept, undefined, 'the part after the wake, slow by itself, was hidden as slept');
  assert.equal(win.routes[0].max, 6_000);
  assert.equal(logged.length, 1);
  assert.match(logged[0][2], /ssh-check 6000 ms/);
  logged.length = 0;
  clock += W.LOG_EVERY_MS;
  watch.tick();
  // an answer begun after the wake is the board's own again
  answer(W.ROUTE_SLOW_MS + 500);
  clock += W.WINDOW_MS;
  win = watch.tick();
  assert.equal(win.slept, undefined);
  assert.equal(logged.length, 1);
  assert.match(logged[0][2], /ssh-check 2500 ms/);
});

test('the folder dialog of the Mac waits for the person: it makes no minute slow', () => {
  let clock = 0;
  const logged = [];
  const watch = W.createSlowWatch({ now: () => clock, log: (...a) => logged.push(a), histogram: fakeLoop(), loadavg: CALM });
  watch.onResponse({ method: 'POST', routeOptions: { url: '/api/fs/pick' } }, { elapsedTime: 17_537, getHeader: () => 'application/json' });
  clock += W.WINDOW_MS;
  assert.equal(watch.tick().routes[0].waits, true);
  assert.equal(logged.length, 0);
});
