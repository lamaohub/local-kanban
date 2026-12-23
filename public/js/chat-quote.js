import { ic, tr } from './core.js';

const GAP = 7; // between the cloud and the line
const EDGE = 8; // it keeps this far from the window's edge
const TOUCH_GAP = 16; // the handles of a selection stand under its last line
const TOUCH_WAIT_MS = 140; // a finger drags the handles: the cloud comes once they rest
const PRESS_MS = 700; // the cloud pressed holds its words this long: a touch drops the selection before the click

/** Selected words as a Markdown quote: every line under its own «>», the empty ones at the ends dropped. */
export function asQuote(words) {
  const lines = String(words ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.filter((l, i) => l || lines[i - 1]).map((l) => (l ? `> ${l}` : '>')).join('\n');
}

/** The field with the quote after what it holds, and an empty line under it — without one Markdown takes the person's
    own words for the quote's last line. */
export function withQuote(field, quote) {
  const now = String(field ?? '').trimEnd();
  return quote ? `${now ? `${now}\n\n` : ''}${quote}\n\n` : String(field ?? '');
}

/** Where the cloud stands: over the end of the first line, else under the last one; `touch` — the other way round (the
    phone's own menu stands over the words). `first`/`last` — the lines in sight, null for one that is not. */
export function cloudSpot({ first, last, size, win, touch = false }) {
  const over = first && { line: first, top: first.top - size.h - GAP, under: false };
  const under = last && { line: last, top: last.bottom + (touch ? TOUCH_GAP : GAP), under: true };
  const fits = (s) => s && s.top >= EDGE && s.top + size.h <= win.h - EDGE;
  const s = (touch ? [under, over] : [over, under]).find(fits);
  if (!s) return null;
  const left = Math.max(EDGE, Math.min(s.line.right - size.w + 14, win.w - size.w - EDGE));
  return { left: Math.round(left), top: Math.round(s.top), under: s.under, tail: Math.round(Math.max(12, Math.min(s.line.right - left - 6, size.w - 12))) };
}

/** Where `words` stand in `text` nearest to `near`; -1 — nowhere. */
export function nearest(text, words, near) {
  if (!words) return -1;
  const after = text.indexOf(words, Math.max(0, near));
  const before = text.lastIndexOf(words, Math.max(0, near));
  if (after < 0 || before < 0) return Math.max(after, before);
  return after - near < near - before ? after : before;
}

// the element of a node, and the point of `root` a number of characters in (`end` — the end of a piece of text, not the
// start of the next one)
const elOf = (n) => (n?.nodeType === 1 ? n : n?.parentElement);
function pointAt(doc, root, chars, end) {
  const walk = doc.createTreeWalker(root, 4 /* text */);
  let left = chars;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (end ? left <= n.data.length : left < n.data.length) return [n, left];
    left -= n.data.length;
  }
  return null;
}
const charsTo = (doc, root, node, offset) => { const r = doc.createRange(); r.setStart(root, 0); r.setEnd(node, offset); return r.toString().length; };

/** A chat at work is drawn anew every few seconds, and the words the person has selected in it would lose their
    selection each time. Called before the repaint; the function it gives puts the selection back on the same words —
    found by their turn, since steps above them come and change. */
export function keepSelection(log, doc = document) {
  const sel = doc.getSelection?.();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!log.contains(r.startContainer) || !log.contains(r.endContainer)) return null;
  const words = r.toString();
  const turn = elOf(r.startContainer)?.closest('.chat-turn[data-at]');
  const at = turn?.dataset.at;
  const off = charsTo(doc, turn || log, r.startContainer, r.startOffset);
  const back = sel.anchorNode === r.endContainer && sel.anchorOffset === r.endOffset; // selected from its end up
  return () => {
    if (log.contains(sel.anchorNode) && !sel.isCollapsed) return; // nothing was drawn over it
    const now = at && [...log.querySelectorAll('.chat-turn[data-at]')].find((t) => t.dataset.at === at);
    if (at && !now) return;
    const from = nearest(log.textContent, words, (now ? charsTo(doc, log, now, 0) : 0) + off);
    const a = from < 0 ? null : pointAt(doc, log, from, false);
    const b = a && pointAt(doc, log, from + words.length, true);
    if (b) sel.setBaseAndExtent(...(back ? [...b, ...a] : [...a, ...b]));
  };
}

// the first and the last line of a range, by its words: a paragraph taken whole gives its box, as wide as the chat
function linesOf(doc, range) {
  const root = range.commonAncestorContainer;
  const nodes = [];
  if (root.nodeType === 3) nodes.push(root);
  else {
    const walk = doc.createTreeWalker(root, 4);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (range.intersectsNode(n) && n.data.trim()) nodes.push(n);
  }
  const rects = (n) => {
    const r = doc.createRange();
    r.setStart(n, n === range.startContainer ? range.startOffset : 0);
    r.setEnd(n, n === range.endContainer ? range.endOffset : n.data.length);
    return [...r.getClientRects()].filter((x) => x.width > 0.5 && x.height > 0);
  };
  const line = (list, from) => { // the pieces of one line together: bold words and a link are nodes of their own
    let l = null;
    for (const n of list) {
      for (const x of from ? rects(n) : rects(n).reverse()) {
        const mid = (x.top + x.bottom) / 2;
        if (l && (mid < l.top || mid > l.bottom)) return l;
        l = l ? { top: Math.min(l.top, x.top), bottom: Math.max(l.bottom, x.bottom), right: Math.max(l.right, x.right) } : { top: x.top, bottom: x.bottom, right: x.right };
      }
    }
    return l;
  };
  return [line(nodes, true), line([...nodes].reverse(), false)];
}

export function wireQuotes(chatOf, doc = document) {
  const win = doc.defaultView;
  let cloud = null;
  let held = null; // {chat, words} of the cloud on the page
  let dragging = false; // the mouse still selects: the cloud comes when it lets go
  let touch = false;
  let pressed = 0;
  let timer = 0;
  let frame = 0;

  function build() {
    cloud = doc.createElement('button');
    cloud.type = 'button';
    cloud.className = 'chat-quote';
    cloud.innerHTML = `${ic('quote', 13)}<span></span>`;
    cloud.lastElementChild.textContent = tr('Quote');
    cloud.title = tr('Put the selected words into the message as a quote');
    // the press must not take the selection away, nor the focus
    cloud.addEventListener('pointerdown', () => { pressed = Date.now(); });
    cloud.addEventListener('mousedown', (e) => e.preventDefault());
    cloud.addEventListener('click', () => {
      const h = held;
      pressed = 0;
      hide();
      if (!h) return;
      doc.getSelection()?.removeAllRanges();
      h.chat.quote(asQuote(h.words));
    });
    doc.body.append(cloud);
  }
  function hide() {
    held = null;
    cloud?.classList.remove('on');
  }

  /** What is selected now: words of one chat that takes messages, or null. */
  function selected() {
    const sel = doc.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0).cloneRange(); // the live one moves the selection itself
    const chat = chatOf(elOf(range.startContainer));
    if (!chat) return null;
    if (!chat.log.contains(range.endContainer)) {
      // a paragraph taken by a triple click ends at the start of what follows it: no words of that are in
      const rest = range.cloneRange();
      rest.setStartAfter(chat.log);
      if (rest.toString().trim()) return null;
      range.setEnd(chat.log, chat.log.childNodes.length);
    }
    const words = sel.toString();
    return words.trim() ? { chat, words, range } : null;
  }

  function look() {
    clearTimeout(timer);
    if (Date.now() - pressed < PRESS_MS) return;
    if (dragging) return;
    const s = selected();
    if (!s) { hide(); return; }
    const inSight = (l) => {
      const el = l && doc.elementFromPoint(Math.max(0, Math.min(l.right - 2, win.innerWidth - 1)), (l.top + l.bottom) / 2);
      return el && (s.chat.log.contains(el) || cloud?.contains(el)) ? l : null;
    };
    if (!cloud) build();
    const [first, last] = linesOf(doc, s.range).map(inSight);
    const spot = cloudSpot({ first, last, touch, size: { w: cloud.offsetWidth, h: cloud.offsetHeight }, win: { w: win.innerWidth, h: win.innerHeight } });
    if (!spot) { hide(); return; }
    held = { chat: s.chat, words: s.words };
    cloud.style.left = `${spot.left}px`;
    cloud.style.top = `${spot.top}px`;
    cloud.style.setProperty('--tail', `${spot.tail}px`);
    cloud.classList.toggle('under', spot.under);
    cloud.getBoundingClientRect(); // a cloud built just now fades in too: its hidden state is drawn first
    cloud.classList.add('on');
  }
  const soon = () => { // the chat scrolls or grows: the cloud goes with its words
    if (!held || frame) return;
    frame = win.requestAnimationFrame(() => { frame = 0; look(); });
  };

  doc.addEventListener('pointerdown', (e) => {
    touch = e.pointerType !== 'mouse';
    if (cloud?.contains(e.target)) return;
    if (!touch && e.button === 0) { dragging = true; hide(); }
  }, true);
  const up = () => { if (dragging) { dragging = false; clearTimeout(timer); timer = setTimeout(look, 0); } }; // a click drops the selection after the mouse is up
  doc.addEventListener('pointerup', up, true);
  doc.addEventListener('pointercancel', up, true);
  doc.addEventListener('dragend', up, true);
  win.addEventListener('blur', up);
  doc.addEventListener('selectionchange', () => {
    if (dragging) return;
    clearTimeout(timer);
    timer = setTimeout(look, touch ? TOUCH_WAIT_MS : 0);
  });
  doc.addEventListener('scroll', soon, { capture: true, passive: true });
  win.addEventListener('resize', soon);
  // Esc takes the cloud away first, not the card under it
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !held) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    doc.getSelection()?.removeAllRanges();
    hide();
  }, true);
}
