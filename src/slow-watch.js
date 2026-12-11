import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { availableParallelism, cpus, loadavg as osLoadavg } from 'node:os';
import { logError } from './db.js';

export const WINDOW_MS = 60_000;
export const LOOP_P95_MS = 300;
export const ROUTE_SLOW_MS = 2000;
export const LOG_EVERY_MS = 10 * 60_000;
export const WINDOWS_KEPT = 60;
export const ROUTES_SHOWN = 5;
export const PAUSE_MS = 10_000;
export const MAC_BUSY_PER_CORE = 3;
const STREAM = /^text\/event-stream/i;
/* Answers that are held open on purpose — not slow: the stream of events (its headers go by `raw.writeHead`, so the reply
   does not know its type) and the long poll of a hook waiting for the person's answer (up to POLL_HOLD_MS, 25 s). */
export const HELD_OPEN = new Set(['GET /api/events', 'GET /api/asks/:id/wait']);
export const WAITS = new Set(['GET /api/health', 'GET /api/health/stands', 'GET /api/health/start', 'GET /api/update-check', 'GET /api/whats-new',
  'POST /api/update', 'POST /api/launch', 'POST /api/tasks/:id/chat', 'POST /api/tasks/:id/chat/queue/:itemId/now',
  // the branch of a task's copy asks GitHub of its pull request (gh, up to 20 s); a pull request pushes and asks gh
  'GET /api/tasks/:id/branch', 'POST /api/tasks/:id/pr',
  'POST /api/voice/warm', 'POST /api/voice',
  // (`quiet`, nothing on the page waits for it); 48 of 176 records of slow minutes on the owner's board were only this
  'GET /api/shipped',
  // the folder dialog of the Mac waits for the person to choose (up to 180 s): both records of the owner's log after beta.36
  'POST /api/fs/pick']);

const ms = (ns) => Math.round(ns / 1e6);
const STEPS = Symbol('slow-watch.steps');
/** Time a step of an answer: `work` (a promise, or a value) — what the route waits on; its time goes under `name` (summed
    when the step comes again) into the record of the request, and the slowest answer of a route keeps them. */
export function timed(req, name, work) {
  const t0 = performance.now();
  const note = () => {
    if (!req || typeof req !== 'object') return;
    const s = req[STEPS] || (req[STEPS] = {});
    s[name] = (s[name] || 0) + performance.now() - t0;
  };
  return Promise.resolve(work).finally(note);
}
const stepsOf = (req) => (req?.[STEPS] ? Object.fromEntries(Object.entries(req[STEPS]).map(([k, v]) => [k, Math.round(v)])) : null);
const CORES = (() => { try { return availableParallelism(); } catch { return cpus().length || 1; } })();

/** A watch with its own clock, histogram and log (replaceable in tests). */
export function createSlowWatch({ now = Date.now, log = logError, histogram = null, loadavg = osLoadavg, cpuUsage = (was) => process.cpuUsage(was), cores = CORES } = {}) {
  const loop = histogram || monitorEventLoopDelay({ resolution: 20 });
  let routes = new Map(); // `${method} ${template}` → {n, total, max, steps (of the slowest)}
  let started = now();
  let cpuAt = cpuUsage();
  const windows = []; // the last WINDOWS_KEPT minutes, oldest first
  let loggedAt = -Infinity;
  let wokeAt = -Infinity;
  let slept = 0;

  /** Fastify `onResponse` hook (root instance): the time of one answer. */
  function onResponse(req, reply, done) {
    const template = req.routeOptions?.url;
    const k = `${req.method} ${template}`;
    if (template && !HELD_OPEN.has(k) && !STREAM.test(String(reply.getHeader?.('content-type') || ''))) {
      let took = Number(reply.elapsedTime);
      // slept through: only its part after the wake is the board's, and that part is timed if it is slow itself
      if (Number.isFinite(took) && took >= PAUSE_MS && now() - took < wokeAt) {
        if (now() - wokeAt > ROUTE_SLOW_MS) took = now() - wokeAt; else { slept++; took = NaN; }
      }
      if (Number.isFinite(took)) {
        const r = routes.get(k) || routes.set(k, { n: 0, total: 0, max: 0, steps: null }).get(k);
        r.n++; r.total += took;
        if (took >= r.max) { r.max = took; r.steps = stepsOf(req); }
      }
    }
    if (typeof done === 'function') done();
  }

  /** Sum the minute up, keep it, start the next; a slow one goes to the error log. Returns the minute. */
  function tick() {
    const at = now();
    const top = [...routes].map(([route, r]) => ({ route, n: r.n, avg: Math.round(r.total / r.n), max: Math.round(r.max), ...(r.steps ? { steps: r.steps } : {}) }))
      .map((r) => (WAITS.has(r.route) ? { ...r, waits: true } : r))
      .sort((a, b) => b.max - a.max).slice(0, ROUTES_SHOWN);
    const used = cpuUsage(cpuAt); // µs of this process since the minute began
    const load = loadavg().map((x) => Math.round(x * 100) / 100);
    const loopMax = loop.count ? ms(loop.max) : 0;
    // the longest the process stood still: one turn of its loop, or the minute itself coming late (the timer of a Mac
    // asleep fires when it wakes). The board's own CPU in the minute tells a busy board from one that was not running
    const stall = Math.max(loopMax, at - started - WINDOW_MS);
    const paused = stall >= PAUSE_MS && (used.user + used.system) / 1000 < stall / 2;
    const macBusy = load[0] >= MAC_BUSY_PER_CORE * cores;
    const win = {
      at, seconds: Math.round((at - started) / 1000),
      loop: loop.count ? { p50: ms(loop.percentile(50)), p95: ms(loop.percentile(95)), max: ms(loop.max) } : null,
      answers: [...routes.values()].reduce((s, r) => s + r.n, 0),
      routes: top,
      // the Mac's load (1, 5, 15 minutes) on its cores, and the share of one core the board took this minute (%)
      machine: { load, cores },
      cpu: at > started ? Math.round(((used.user + used.system) / 1000 / (at - started)) * 100) : null,
      ...(paused ? { paused: true } : {}),
      ...(macBusy ? { mac_busy: true } : {}),
      ...(slept ? { slept } : {}),
    };
    if (paused) wokeAt = at;
    slept = 0;
    loop.reset();
    routes = new Map();
    started = at;
    cpuAt = cpuUsage();
    windows.push(win);
    if (windows.length > WINDOWS_KEPT) windows.shift();
    const slowLoop = win.loop && win.loop.p95 > LOOP_P95_MS;
    const slowRoutes = top.filter((r) => r.max > ROUTE_SLOW_MS && !r.waits);
    if ((slowLoop || slowRoutes.length) && !paused && !macBusy && at - loggedAt >= LOG_EVERY_MS) {
      loggedAt = at;
      const stood = !slowLoop && win.loop && win.loop.max > ROUTE_SLOW_MS;
      const what = [
        slowLoop ? `the event loop waited ${win.loop.p95} ms at p95 (max ${win.loop.max} ms)` : null,
        stood ? `the event loop stood still once for ${win.loop.max} ms — the answers of that moment waited behind it` : null,
        slowRoutes.length ? `answers slower than ${ROUTE_SLOW_MS / 1000} s: ${slowRoutes.map((r) => `${r.route} ${r.max} ms`).join(', ')}` : null,
        `the Mac's load ${load[0]} on ${cores} cores, the board took ${win.cpu ?? '?'}% of a core`,
      ].filter(Boolean).join('; ');
      log('server', 'slow', `The board was slow for a minute — ${what}`, JSON.stringify(win));
    }
    return win;
  }

  /** What «Health» shows: the last minute, the worst minute of the hour, and the slowest routes of the hour. */
  function view() {
    const last = windows.at(-1) || null;
    // a minute the process stood still in has the pause in its figures, not the board's speed
    const awake = windows.filter((w) => !w.paused);
    const worst = awake.reduce((w, x) => (x.loop && (!w || x.loop.p95 > w.loop.p95) ? x : w), null);
    const byRoute = new Map();
    for (const w of awake) for (const r of w.routes) {
      const b = byRoute.get(r.route);
      if (!b || r.max > b.max) byRoute.set(r.route, { route: r.route, max: r.max, at: w.at, ...(r.waits ? { waits: true } : {}) });
    }
    const slowest = [...byRoute.values()].sort((a, b) => b.max - a.max).slice(0, ROUTES_SHOWN);
    return {
      limits: { loop_p95_ms: LOOP_P95_MS, route_ms: ROUTE_SLOW_MS, window_s: WINDOW_MS / 1000 },
      minutes: windows.length,
      last, worst: worst ? { at: worst.at, loop: worst.loop } : null, slowest,
      slow: Boolean(last && !last.paused && !last.mac_busy && ((last.loop && last.loop.p95 > LOOP_P95_MS) || last.routes.some((r) => r.max > ROUTE_SLOW_MS && !r.waits))),
      ...(last?.mac_busy ? { mac_busy: true } : {}),
    };
  }

  return { onResponse, tick, view, start: () => loop.enable?.(), stop: () => loop.disable?.() };
}

/** The watch of this process: started by server.js, read by GET /api/health/load. */
export const slowWatch = createSlowWatch();
export function startSlowWatch() {
  slowWatch.start();
  setInterval(() => { try { slowWatch.tick(); } catch { /* a measure never brings the board down */ } }, WINDOW_MS).unref();
}
