import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  glyphsOn, frameWait, strainStep, frameStep, FRAME_RUN, repaintEvery, UNSTRAINED, STRAIN_FRAME_MS, STRAIN_REPAINT_MS, STRAIN_HOLD_MS, REPAINT_MS, NARROW_REPAINT_MS, IDLE_MS, sceneClock, makePing, reveal, livePings, addPing, terrain, shade, depthShade, glyphAt, isBackground, BACKGROUND, LAYERS, MAX_PINGS, FORM_AT, FORM_PX,
} from '../public/js/glyphs.js';

const mid = () => 0.5;

test('CK-679: a hidden tab stops the scene clock, and the scene goes on from the same place when the tab is back', () => {
  const c = sceneClock();
  assert.equal(c.at(1000), 1000);
  c.pause(2000);
  assert.equal(c.at(2000), 2000);
  assert.equal(c.at(60000), 2000, 'while hidden the scene stands where it was hidden');
  c.pause(70000);
  assert.equal(c.at(80000), 2000, 'a second hide does not move the moment it stopped at');
  c.resume(90000);
  assert.equal(c.at(90000), 2000, 'back on the tab — the same picture, not one a minute and a half later');
  assert.equal(c.at(90500), 2500, 'and it moves on at the usual pace');
  c.resume(91000);
  assert.equal(c.at(91000), 3000, 'a resume without a pause changes nothing');
  assert.equal(c.paused, false);
});

test('CK-679: a hidden tab keeps the last frame instead of wiping it', () => {
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8');
  const halt = src.slice(src.indexOf('function halt()'), src.indexOf('\n}\n', src.indexOf('function halt()')));
  assert.match(halt, /document\.hidden[\s\S]*freeze\(\)/, 'hidden → freeze');
  const freeze = src.slice(src.indexOf('function freeze()'), src.indexOf('\n}\n', src.indexOf('function freeze()')));
  assert.doesNotMatch(freeze, /clearRect\(0, 0, innerWidth/, 'freeze must not wipe the canvas');
  assert.match(src, /document\.addEventListener\('visibilitychange', syncGlyphs\)/);
  assert.match(src.slice(src.indexOf('export function syncGlyphs'), src.indexOf('export function pulse')), /halt\(\)/);
});

test('the background runs only in design v3 with the switch on, without reduced motion, on a visible tab', () => {
  const ok = { design: 'v3', enabled: true, reducedMotion: false, hidden: false };
  assert.equal(glyphsOn(ok), true);
  assert.equal(glyphsOn({ ...ok, design: 'v2' }), false);
  assert.equal(glyphsOn({ ...ok, design: undefined }), false);
  assert.equal(glyphsOn({ ...ok, enabled: false }), false);
  assert.equal(glyphsOn({ ...ok, reducedMotion: true }), false);
  assert.equal(glyphsOn({ ...ok, hidden: true }), false);
});

test('the clouds drift from right to left instead of popping up', () => {
  for (let l = 0; l < LAYERS.length; l++) {
    let shifted = 0, still = 0, n = 0;
    for (let y = 30; y < 900; y += 47) for (let x = 20; x < 1300; x += 37) {
      const now = terrain(x, y, 11, l);
      shifted += Math.abs(now - terrain(x + LAYERS[l].speed, y, 10, l));
      still += Math.abs(now - terrain(x, y, 10, l));
      n++;
    }
    assert.ok(shifted / n < (still / n) * 0.4, `layer ${l} does not drift to the left (${(shifted / n).toFixed(3)} vs ${(still / n).toFixed(3)})`);
  }
});

test('the layers are depth: the far one is smaller, dimmer and slower, the near one hides it', () => {
  for (let i = 1; i < LAYERS.length; i++) {
    const far = LAYERS[i - 1], near = LAYERS[i];
    assert.ok(near.speed > far.speed && near.scale > far.scale && near.gain > far.gain, `layer ${i} is not nearer than ${i - 1}`);
  }
  assert.deepEqual(depthShade([0.5, 0.7, 0.4]), { layer: 2, light: 0.4 * LAYERS[2].gain }, 'the near form does not hide the far ones');
  assert.equal(depthShade([0.5, 0, 0]).layer, 0, 'a far form behind empty space is hidden');
  assert.equal(depthShade([0, 0, 0]).layer, -1);
  assert.ok(Math.max(...LAYERS.map((l) => l.gain)) <= 0.35, 'the background is as loud as a sonar pulse');
});

test('the scene leaves empty space between small forms', () => {
  let n = 0, form = 0;
  for (let y = 0; y < 900; y += 19) for (let x = 0; x < 1400; x += 7.4) { n++; if (terrain(x, y, 10) >= FORM_AT) form++; }
  const share = form / n;
  assert.ok(share > 0.35 && share < 0.8, `forms cover ${(share * 100).toFixed(0)}% of the screen`);
  assert.ok(FORM_PX <= 100 && LAYERS.every((L) => L.scale <= 150), `forms of ${LAYERS.map((L) => L.scale).join('/')}px are not small`);
  let crossings = 0;
  for (let x = 0, was = terrain(0, 300, 10) >= FORM_AT; x < 1400; x += 6) {
    const is = terrain(x, 300, 10) >= FORM_AT;
    if (is !== was) crossings++;
    was = is;
  }
  assert.ok(crossings >= 4, `only ${crossings} edges of forms across the screen — the forms are huge`);
});

test('the clouds of all layers together leave empty space between them', () => {
  let n = 0, any = 0;
  for (let y = 0; y < 900; y += 19) for (let x = 0; x < 1400; x += 7.4) {
    n++;
    if (LAYERS.some((L, l) => terrain(x, y, 10, l) >= L.at)) any++;
  }
  const share = any / n;
  assert.ok(share > 0.35 && share < 0.7, `the clouds cover ${(share * 100).toFixed(0)}% of the screen`);
});

test('a symbol rides with its cloud and flickers now and then', () => {
  assert.equal(glyphAt(120, 7, 2, 10), glyphAt(120, 7, 2, 10));
  let changed = 0;
  for (let jw = 0; jw < 200; jw++) if (glyphAt(jw, 3, 1, 10) !== glyphAt(jw, 3, 1, 12)) changed++;
  assert.ok(changed > 100, `only ${changed} of 200 symbols changed in 2 s — they do not flicker`);
  let same = 0;
  for (let jw = 0; jw < 200; jw++) if (glyphAt(jw, 3, 1, 10) === glyphAt(jw, 3, 1, 10.05)) same++;
  assert.ok(same > 180, `symbols change every frame (${200 - same} of 200 in 50 ms)`);
});

test('forms are lit like 3D surfaces — the side facing the light is brighter than the side away from it', () => {
  const h = FORM_AT + 0.15;
  assert.equal(shade(FORM_AT - 0.01, FORM_AT, FORM_AT), 0, 'empty space lights up');
  const dh = 3 / FORM_PX;
  const facing = shade(h, h + dh, h + dh), away = shade(h, h - dh, h - dh);
  assert.ok(facing > away + 0.15, `no 3D: lit side ${facing.toFixed(2)}, shadow side ${away.toFixed(2)}`);
  for (const [a, b, c] of [[0.6, 0.5, 0.7], [0.9, 0.95, 0.85], [0.5, 0.5, 0.5]]) {
    const v = shade(a, b, c);
    assert.ok(v >= 0 && v <= 1);
  }
});

test('a ping lights only where its front has passed — brightest at the front, fading behind it — and ends', () => {
  const p = makePing(0, 0, 0, mid);
  const t = 600, front = (t / 1000) * p.speed;
  assert.equal(reveal(p, front + 20, t), 0, 'the ping lights ahead of its front');
  const atFront = reveal(p, front - 5, t), behind = reveal(p, front - 200, t);
  assert.ok(atFront > 0.5, `the front is dim (${atFront})`);
  assert.ok(behind > 0 && behind < atFront * 0.75, `nothing fades behind the front (${behind} vs ${atFront})`);
  const late = p.life - 100, lateFront = Math.min(p.reach, (late / 1000) * p.speed);
  assert.ok(reveal(p, lateFront - 5, late) < atFront * 0.5, 'the ping does not fade with age');
  assert.equal(reveal(p, 50, p.life), 0, 'the ping never ends');
  assert.equal(reveal(p, 10, -1), 0);
});

test('pings end and are kept few', () => {
  const p = makePing(0, 0, 0, mid);
  assert.deepEqual(livePings([p], p.life + 1), []);
  let list = [];
  for (let i = 0; i < 30; i++) list = addPing(list, makePing(i, 0, i, mid));
  assert.equal(list.length, MAX_PINGS);
  assert.equal(list.at(-1).x, 29, 'the newest ping was dropped instead of the oldest');
});

test('frames follow the display rate on a wide screen — only a narrow one waits between frames (CK-794)', () => {
  assert.equal(frameWait(false), 0, 'a wide screen waits between frames');
  assert.ok(frameWait(true) >= 40, 'a narrow screen draws at the display rate');
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const body = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert.match(body('next'), /if \(!wait\) \{ frame = requestAnimationFrame\(draw\); return; \}/, 'a wide screen does not ask for every frame');
  assert.match(body('next'), /setTimeout\(/, 'a narrow screen keeps the display waking up for nothing');
  assert.doesNotMatch(body('draw'), /now\s*-\s*\w+\s*<|frameDue/, 'draw() skips frames');
});

test('CK-794: a minute without the person the background stands still, and their first move brings it back', () => {
  const ok = { design: 'v3', enabled: true, reducedMotion: false, hidden: false };
  assert.equal(glyphsOn({ ...ok, idle: true }), false, 'an idle page keeps the scene moving');
  assert.equal(IDLE_MS, 60000);
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8');
  const halt = src.slice(src.indexOf('function halt()'), src.indexOf('\n}\n', src.indexOf('function halt()')));
  assert.match(halt, /idle: false[\s\S]*freeze\(\)/, 'idle wipes the scene instead of freezing it');
  assert.match(src, /idle: performance\.now\(\) - activeAt >= IDLE_MS/);
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) assert.ok(src.includes(`'${ev}'`), `${ev} does not wake the background`);
});

test('only a click on empty background sends a pulse — not on buttons, cards, fields or other interface', () => {
  const el = (cls) => ({ matches: (sel) => sel.split(',').map((x) => x.trim()).includes(cls) });
  for (const bg of ['.main', '.board', '.col-body', '.dashboard', '.chaos-view', '.now-view']) assert.equal(isBackground(el(bg)), true, `${bg} is background`);
  for (const ui of ['.card', '.btn-primary', '.btn-icon', '.proj', '.panel', '.col-head', '.search', '.chaos-card', '.kbsel-btn']) {
    assert.equal(isBackground(el(ui)), false, `a click on ${ui} sends a pulse`);
  }
  assert.equal(isBackground(null), false);
  for (const bad of ['button', 'input', 'textarea', 'select', '.card', '.panel', '.proj', '.btn', '.kbsel', '.chip']) {
    assert.ok(!BACKGROUND.split(',').map((x) => x.trim()).some((s) => s === bad || s.startsWith(bad + '-') || s.startsWith(bad + '.')), `${bad} is listed as background`);
  }
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8');
  assert.match(src, /if \(e\.button !== 0 \|\| !isBackground\(e\.target\)\) return;/, 'the click handler does not ask isBackground');
  assert.doesNotMatch(readFileSync(new URL('../public/js/settings.js', import.meta.url), 'utf8'), /\bpulse\(/);
});

// loop that ran on the real time (the scene jumped on by the time it was hidden) both left the suite green
test('CK-679: the loop runs on the scene clock — paused on hide, resumed when the tab is back', () => {
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8');
  const body = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert.match(body('freeze'), /clock\.pause\(now\)/, 'a hidden tab keeps the scene going');
  assert.match(body('wake'), /clock\.resume\(performance\.now\(\)\)[\s\S]*next\(\)/, 'back on the tab, the scene never moves again');
  assert.match(body('draw'), /const T = clock\.at\(now\);[\s\S]*repaint\(T\)[\s\S]*paintLayers\(t\)/, 'the scene runs on the real time and jumps by the time the tab was hidden');
});

// the mouse, 3–5% without it. Late frames say the Mac is busy: the background then draws a few frames a second
test('the background draws rarely while frames come late, and back at every frame once they are on time', () => {
  const run = (s, gap, wait, from, n) => { let x = s; for (let i = 0; i < n; i++) x = strainStep(x, gap, wait, from + i * (gap || 1)); return x; };
  let s = run(UNSTRAINED, 8.3, 0, 0, 30); // a 120 Hz display
  assert.equal(s.strained, false, 'frames at the rate of the display slowed the background down');
  assert.ok(Math.abs(s.frameMs - 8.3) < 0.01, 'the frame of the display is the shortest gap seen');
  assert.equal(strainStep(s, 300, 0, 300).strained, false, 'one hitch of the collector slowed the background down');
  let n = 0;
  while (!s.strained && n < 100) { s = strainStep(s, 20, 0, 1000 + n * 20); n += 1; }
  assert.ok(s.strained && n <= 20, `frames at 50 a second on a 120 Hz display did not slow it down in ${n}`);
  const since = s.since;
  assert.equal(frameWait(false, true), STRAIN_FRAME_MS);
  assert.equal(frameWait(true, true), STRAIN_FRAME_MS);
  assert.equal(frameWait(false, false), 0, 'a Mac with time to spare lost frames');
  assert.equal(repaintEvery(false, true), STRAIN_REPAINT_MS);
  assert.equal(repaintEvery(false, false), REPAINT_MS);
  assert.equal(repaintEvery(true, false), NARROW_REPAINT_MS);
  // frames on time again — the rest it gave the Mac: it holds STRAIN_HOLD_MS, a frame after a timer waits one frame more
  s = run(s, STRAIN_FRAME_MS + 8.3, STRAIN_FRAME_MS, since + 125, 40);
  assert.equal(s.strained, true, 'the background went back to every frame before STRAIN_HOLD_MS');
  s = strainStep(s, STRAIN_FRAME_MS + 8.3, STRAIN_FRAME_MS, since + STRAIN_HOLD_MS + 1);
  assert.equal(s.strained, false, 'frames on time after STRAIN_HOLD_MS did not bring every frame back');
  // a frame of the display never seen shorter than 16.7 ms: a 60 Hz display at its rate is not late
  assert.equal(run(UNSTRAINED, 16.7, 0, 0, 50).strained, false);
  assert.equal(strainStep(UNSTRAINED, 2, 0, 0).frameMs, UNSTRAINED.frameMs, 'two callbacks of one frame read as a 500 Hz display');
  assert.ok(STRAIN_HOLD_MS >= 5000);
  const src = readFileSync(new URL('../public/js/glyphs.js', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const body = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at)); };
  assert.match(body('draw'), /strain = strainStep\(strain, now - frameAt, askedWait, now\)/);
  assert.match(body('next'), /frameWait\(narrow, strain\.strained\)/);
  assert.match(body('cancel'), /frameAt = null/, 'the time the background stood counted as a late frame');
});

// power, an outside monitor) every frame read as a frame late and the background swung between 8 frames a second and full
// speed; one short gap of a jittery display set it too low for good (8 of 20 runs slowed a free Mac). A display with
// jitter, seeded: the gap after a timer waits for the next frame of the display.
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// phases: [frame of the display, jitter ±ms, how long, frames of the display a frame takes (busy Mac) or 1]
function display(seed, phases, { outlierAt = -1 } = {}) {
  const r = seeded(seed);
  let s = UNSTRAINED, now = 0, i = 0, slowed = 0, firstSlow = -1;
  for (const [p, jitter, ms, frames = () => 1] of phases) {
    const end = now + ms;
    while (now < end) {
      const wait = frameWait(false, s.strained);
      let gap = wait ? (Math.ceil(wait / p) + r()) * p : frames(r) * p;
      gap += (r() * 2 - 1) * jitter;
      if (i === outlierAt) gap = 4.5;
      now += gap; i += 1;
      const was = s.strained;
      s = strainStep(s, gap, wait, now);
      if (s.strained && !was) { slowed += 1; if (firstSlow < 0) firstSlow = i; }
    }
  }
  return { s, slowed, firstSlow, frames: i };
}
const HZ120 = 1000 / 120, HZ60 = 1000 / 60;

test('CK-1025: a display switched from 120 to 60 Hz on a free Mac keeps the background at full speed', () => {
  for (let seed = 1; seed <= 25; seed++) {
    for (const jitter of [0.6, 1.5]) {
      const { s, slowed } = display(seed, [[HZ120, jitter, 5000], [HZ60, jitter, 60_000]]);
      assert.equal(slowed, 0, `seed ${seed}, ±${jitter} ms: the background slowed down ${slowed}× on a free Mac after 120 → 60 Hz`);
      // the mean of a run, within the jitter of FRAME_RUN gaps
      assert.ok(Math.abs(s.frameMs - HZ60) < HZ60 * 0.1, `seed ${seed}: the frame of the display is ${s.frameMs.toFixed(2)} ms at 60 Hz`);
      const back = display(seed, [[HZ60, jitter, 5000], [HZ120, jitter, 5000]]).s;
      assert.ok(Math.abs(back.frameMs - HZ120) < HZ120 * 0.1, `seed ${seed}: 60 → 120 Hz left the frame at ${back.frameMs.toFixed(2)} ms`);
    }
  }
});

test('CK-1025: one short gap of a jittery display does not slow a free Mac down', () => {
  for (let seed = 1; seed <= 100; seed++) {
    const at = 50 + Math.floor(seeded(seed * 7)() * 2000);
    const { s, slowed } = display(seed, [[HZ120, 1.5, 30_000]], { outlierAt: at });
    assert.equal(slowed, 0, `seed ${seed}: a 4.5 ms gap at frame ${at} slowed the background down`);
    assert.ok(Math.abs(s.frameMs - HZ120) < HZ120 * 0.1, `seed ${seed}: the frame of the display is ${s.frameMs.toFixed(2)} ms`);
  }
  // a run that came out a little short of the frame known moves it only halfway: the jitter of one run does not set it low
  const run = { n: FRAME_RUN - 1, sum: (FRAME_RUN - 1) * 7.5, min: 7.5, max: 7.5 };
  assert.ok(Math.abs(frameStep({ frameMs: HZ120, run }, 7.5, 0).frameMs - (HZ120 + 7.5) / 2) < 1e-9);
  assert.ok(Math.abs(frameStep({ frameMs: HZ120, run: { ...run, sum: (FRAME_RUN - 1) * HZ60, min: HZ60, max: HZ60 } }, HZ60, 0).frameMs - HZ60) < 1e-9, 'a display at another rate is taken at once');
});

test('CK-1025: a busy Mac is still found out — learning the frame anew does not take its late frames for a slower display', () => {
  // a busy Mac misses frames of the display: two or three of them a frame, at 120 Hz — and at 60
  for (const p of [HZ120, HZ60]) {
    for (let seed = 1; seed <= 40; seed++) {
      const { slowed, firstSlow } = display(seed, [[p, 0.6, 3000], [p, 0.6, 3000, (r) => (r() < 0.5 ? 2 : 3)]]);
      const freeFrames = Math.ceil(3000 / p);
      assert.ok(slowed >= 1 && firstSlow - freeFrames <= 20, `seed ${seed}, ${p.toFixed(1)} ms: a busy Mac slowed the background down after ${firstSlow - freeFrames} frames`);
    }
  }
  // the very same frames, two of the display each, steady: that is a 60 Hz display, and the run learns it
  assert.equal(display(1, [[HZ120, 0.6, 3000], [HZ120, 0, 30_000, () => 2]]).slowed, 0);
});

test('CK-1025: the background goes back to every frame by the average lateness, not by the clock alone', () => {
  let s = UNSTRAINED;
  for (let i = 0; i < 30; i++) s = strainStep(s, HZ120, 0, i * HZ120);
  let now = 1000;
  for (let i = 0; i < 60 && !s.strained; i++) { now += 40; s = strainStep(s, 40, 0, now); }
  assert.equal(s.strained, true, 'frames at 25 a second on a 120 Hz display did not slow the background down');
  const since = s.since;
  // still busy past STRAIN_HOLD_MS: frames after the timer come late — under the threshold to slow down, over a third of it
  const busy = STRAIN_FRAME_MS + 2.6 * HZ120;
  while (now < since + STRAIN_HOLD_MS + 3000) { now += busy; s = strainStep(s, busy, STRAIN_FRAME_MS, now); }
  assert.ok(s.late > 1 / 3 && s.late < 1, `the average is ${s.late.toFixed(2)}`);
  assert.equal(s.strained, true, 'a Mac still busy after STRAIN_HOLD_MS got every frame back');
  // on time again: the average falls below a third of the threshold some frames later, not at once
  now += STRAIN_FRAME_MS + HZ120;
  s = strainStep(s, STRAIN_FRAME_MS + HZ120, STRAIN_FRAME_MS, now);
  assert.equal(s.strained, true, 'one frame on time brought every frame back while the average is still late');
  let n = 1;
  while (s.strained && n < 100) { now += STRAIN_FRAME_MS + HZ120; s = strainStep(s, STRAIN_FRAME_MS + HZ120, STRAIN_FRAME_MS, now); n += 1; }
  assert.ok(!s.strained && s.late <= 1 / 3, `frames on time did not bring every frame back in ${n}`);
});
