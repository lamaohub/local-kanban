// STRAIN_REPAINT_MS — the redraw of the symbols is most of the work it gives up. `repaintEvery` said so, but nothing held
// `draw` to it: a draw that redrew the symbols at the full-speed pace kept the suite green. The real module on stand-ins of
// the page, its frames driven by hand: a canvas of a layer cleared is one redraw of the symbols.
// Run: node --test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

const made = [];
let raf = null, timers = [];
let g;

function canvas() {
  const c = { id: '', width: 300, height: 150, clears: 0, setAttribute() {} };
  c.getContext = () => ({
    setTransform() {}, measureText: () => ({ width: 6 }), clearRect() { c.clears += 1; }, drawImage() {}, fillText() {},
    set font(v) {}, set textBaseline(v) {},
  });
  made.push(c);
  return c;
}

before(async () => {
  Object.assign(globalThis, {
    innerWidth: 1000, innerHeight: 600, window: { devicePixelRatio: 1 },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn) => { raf = fn; return 1; }, cancelAnimationFrame() { raf = null; },
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { timers = timers.filter((x) => x !== t); },
  });
  globalThis.document = {
    hidden: false, documentElement: { dataset: { design: 'v3' } }, body: { prepend() {} },
    createElement: canvas, addEventListener() {},
  };
  g = await import('../public/js/glyphs.js');
  g.initGlyphs({ enabled: () => true });
});

const repaints = () => made.slice(1).reduce((n, c) => n + c.clears, 0) / g.LAYERS.length; // made[0] — the screen
let now = 1000;
// the next frame `gap` ms after the last one; a frame asked after a timer comes once the timer fires
function frame(gap) {
  const waited = timers.shift(); // the only timer here is the wait for the next frame
  if (waited) waited.fn();
  assert.ok(raf, 'no frame asked for');
  const fn = raf;
  raf = null;
  now += gap;
  fn(now);
  return waited ? waited.ms : 0;
}

test('a free Mac: every frame of the display, the symbols worked out anew every REPAINT_MS', () => {
  assert.equal(made.length, 4, 'the screen and three layers');
  frame(1000 / 120);
  const from = repaints(), at = now;
  for (let i = 0; i < 120; i++) assert.equal(frame(1000 / 120), 0, 'a free Mac waits between frames');
  const n = repaints() - from, due = (now - at) / g.REPAINT_MS;
  assert.ok(n >= due - 1 && n <= due + 1, `${n} redraws of the symbols in ${Math.round(now - at)} ms`);
});

test('a busy Mac: frames STRAIN_FRAME_MS apart, and the symbols worked out anew only every STRAIN_REPAINT_MS', () => {
  let n = 0;
  while (!timers.length && n < 60) { frame(40); n += 1; } // a frame every 40 ms on a 120 Hz display
  assert.ok(timers.length, `frames at 25 a second on a 120 Hz display did not slow the background down in ${n}`);
  frame(g.STRAIN_FRAME_MS + 1000 / 120);
  const from = repaints(), at = now;
  let frames = 0;
  while (now - at < 4000) { assert.equal(frame(g.STRAIN_FRAME_MS + 1000 / 120), g.STRAIN_FRAME_MS); frames += 1; }
  const n2 = repaints() - from, due = (now - at) / g.STRAIN_REPAINT_MS;
  assert.ok(n2 >= 1, 'the symbols stood still on a busy Mac');
  assert.ok(n2 <= Math.ceil(due) + 1, `${n2} redraws of the symbols in ${frames} frames over ${Math.round(now - at)} ms — at every frame, not every STRAIN_REPAINT_MS`);
});
