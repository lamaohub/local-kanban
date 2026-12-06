// A small DOM for tests that run a page module in node:vm (public/js/chat.js, public/js/now-terms.js): markup put in by
// innerHTML is parsed into elements, selectors are matched the way the page writes them (classes, attributes, :not(),
// :scope, descendant and child), and element.animate() is recorded instead of played. No layout of its own: a test
// gives `doc.rect(el)` (the box of an element) and `doc.height(el)` (the scroll height of a list) when it needs them.

const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
});
const encode = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const camel = (s) => s.replace(/-([a-z])/g, (_, x) => x.toUpperCase());
const kebab = (s) => s.replace(/[A-Z]/g, (x) => `-${x.toLowerCase()}`);

class Text {
  constructor(doc, data) { this.doc = doc; this.data = data; this.parentNode = null; }
  get nodeType() { return 3; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  get isConnected() { return Boolean(this.parentNode?.isConnected); }
  remove() { this.parentNode?._take(this); }
}

// one compound of a selector: tag, classes, attributes, :not(...), :scope
function parseCompound(s) {
  const c = { tag: null, classes: [], attrs: [], nots: [], scope: false };
  let i = 0;
  const name = () => { const m = /^[\w-]+/.exec(s.slice(i)); i += m ? m[0].length : 0; return m ? m[0] : ''; };
  if (/^[a-z*]/i.test(s)) { const t = s[0] === '*' ? (i++, '*') : name(); c.tag = t === '*' ? null : t.toLowerCase(); }
  while (i < s.length) {
    const ch = s[i];
    if (ch === '.') { i++; c.classes.push(name()); } else if (ch === '#') { i++; c.attrs.push(['id', '=', name()]); } else if (ch === '[') {
      const end = s.indexOf(']', i);
      const m = /^([\w-]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?$/.exec(s.slice(i + 1, end).trim());
      c.attrs.push([m[1], m[2] || null, m[3] ?? m[4] ?? m[5] ?? null]);
      i = end + 1;
    } else if (s.startsWith(':scope', i)) { c.scope = true; i += 6; } else if (s.startsWith(':not(', i)) {
      let depth = 1; let j = i + 5;
      for (; j < s.length && depth; j++) { if (s[j] === '(') depth++; else if (s[j] === ')') depth--; }
      c.nots.push(parseList(s.slice(i + 5, j - 1)));
      i = j;
    } else throw new Error(`mini-dom: selector not understood: ${s}`);
  }
  return c;
}
// a complex selector, right to left: [{compound, combinator to the one before}]
function parseComplex(s) {
  const parts = s.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
  const out = [];
  let comb = ' ';
  for (const p of parts) {
    if (p === '>') { comb = '>'; continue; }
    out.push({ c: parseCompound(p), comb });
    comb = ' ';
  }
  return out;
}
function parseList(s) {
  const list = []; let depth = 0; let from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(' || s[i] === '[') depth++; else if (s[i] === ')' || s[i] === ']') depth--; else if (s[i] === ',' && !depth) { list.push(s.slice(from, i)); from = i + 1; }
  }
  list.push(s.slice(from));
  return list.map(parseComplex);
}
function matchCompound(el, c, scope) {
  if (c.scope && el !== scope) return false;
  if (c.tag && el.tagName.toLowerCase() !== c.tag) return false;
  const cls = el._classes();
  if (c.classes.some((x) => !cls.includes(x))) return false;
  for (const [k, op, v] of c.attrs) {
    if (!el.hasAttribute(k)) return false;
    if (op === '=' && el.getAttribute(k) !== v) return false;
  }
  return !c.nots.some((list) => list.some((cx) => matchComplex(el, cx, scope)));
}
function matchComplex(el, cx, scope) {
  const walk = (node, k) => {
    if (!matchCompound(node, cx[k].c, scope)) return false;
    if (k === 0) return true;
    if (cx[k].comb === '>') return node.parentNode instanceof Element && walk(node.parentNode, k - 1);
    for (let p = node.parentNode; p instanceof Element; p = p.parentNode) if (walk(p, k - 1)) return true;
    return false;
  };
  return walk(el, cx.length - 1);
}

export class Element {
  constructor(doc, tag) {
    this.doc = doc; this.tagName = tag.toUpperCase(); this.childNodes = []; this.parentNode = null; this.attrs = new Map();
    this.style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] ?? ''; }, removeProperty(k) { delete this[k]; } };
    this.listeners = {}; this.hidden = false; this.disabled = false; this.value = ''; this._top = 0; this.clientHeight = 0; this.clientWidth = 0;
    const el = this;
    this.dataset = new Proxy({}, {
      get: (_, k) => (typeof k === 'string' && el.attrs.has(`data-${kebab(k)}`) ? el.attrs.get(`data-${kebab(k)}`) : undefined),
      set: (_, k, v) => { el.attrs.set(`data-${kebab(k)}`, String(v)); return true; },
      has: (_, k) => el.attrs.has(`data-${kebab(k)}`),
      deleteProperty: (_, k) => { el.attrs.delete(`data-${kebab(k)}`); return true; },
    });
  }
  get nodeType() { return 1; }
  _classes() { return (this.attrs.get('class') || '').split(/\s+/).filter(Boolean); }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  get classList() {
    const el = this;
    const list = this._classes();
    const put = (l) => el.attrs.set('class', l.join(' '));
    return Object.assign(list, {
      contains: (c) => el._classes().includes(c),
      add: (...cs) => put([...new Set([...el._classes(), ...cs])]),
      remove: (...cs) => put(el._classes().filter((x) => !cs.includes(x))),
      toggle: (c, on) => { const has = el._classes().includes(c); const want = on === undefined ? !has : Boolean(on); if (want !== has) (want ? list.add : list.remove)(c); return want; },
    });
  }
  get id() { return this.attrs.get('id') || ''; }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  get title() { return this.attrs.get('title') || ''; }
  set title(v) { this.attrs.set('title', String(v)); }
  get type() { return this.attrs.get('type') || ''; }
  set type(v) { this.attrs.set('type', String(v)); }

  get children() { return this.childNodes.filter((n) => n instanceof Element); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextSibling() { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  get nextElementSibling() { const s = this.parentNode?.children; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  get isConnected() { return this === this.doc.root || Boolean(this.parentNode?.isConnected); }
  _take(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; }
  _put(n, i = this.childNodes.length) {
    if (typeof n === 'string') n = new Text(this.doc, n);
    n.parentNode?._take(n);
    n.parentNode = this;
    this.childNodes.splice(i, 0, n);
    return n;
  }
  appendChild(n) { return this._put(n); }
  append(...ns) { for (const n of ns) this._put(n); }
  insertBefore(n, at) { const i = at ? this.childNodes.indexOf(at) : -1; return this._put(n, i < 0 ? this.childNodes.length : i); }
  after(...ns) { const p = this.parentNode; if (!p) return; let i = p.childNodes.indexOf(this) + 1; for (const n of ns) { p._put(n, i); i += 1; } }
  remove() { this.parentNode?._take(this); }
  // as the DOM: the nodes go before the first sibling after this one that is not among them (this one may be)
  replaceWith(...ns) {
    const p = this.parentNode; if (!p) return;
    let next = this.nextSibling;
    while (next && ns.includes(next)) next = next.nextSibling;
    p._take(this);
    for (let n of ns) {
      if (typeof n === 'string') n = new Text(this.doc, n); else n.parentNode?._take(n);
      p._put(n, next ? p.childNodes.indexOf(next) : p.childNodes.length);
    }
  }
  // only the two places the page uses: before the first child and after the last
  insertAdjacentHTML(where, html) {
    const t = this.doc.createElement('template');
    parseInto(t, String(html));
    const ns = [...t.childNodes];
    if (where === 'afterbegin') { let i = 0; for (const n of ns) { this._put(n, i); i += 1; } } else if (where === 'beforeend') this.append(...ns);
    else throw new Error(`mini-dom: insertAdjacentHTML ${where} is not modelled`);
  }
  contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }

  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { for (const n of [...this.childNodes]) this._take(n); if (String(v)) this._put(String(v)); }
  get innerHTML() { return this.childNodes.map((n) => (n instanceof Element ? n.outerHTML : encode(n.data))).join(''); }
  set innerHTML(html) {
    for (const n of [...this.childNodes]) this._take(n);
    parseInto(this, String(html));
    this.doc.drawn?.(this);
  }
  get outerHTML() {
    const tag = this.tagName.toLowerCase();
    const attrs = [...this.attrs].map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
    return VOID.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
  }

  _all() { const out = []; const walk = (e) => { for (const k of e.children) { out.push(k); walk(k); } }; walk(this); return out; }
  querySelectorAll(sel) { const list = parseList(sel); return this._all().filter((e) => list.some((cx) => matchComplex(e, cx, this))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  matches(sel) { return parseList(sel).some((cx) => matchComplex(this, cx, this)); }
  closest(sel) { for (let p = this; p instanceof Element; p = p.parentNode) if (p.matches(sel)) return p; return null; }

  addEventListener(type, f) { (this.listeners[type] ||= []).push(f); }
  removeEventListener(type, f) { this.listeners[type] = (this.listeners[type] || []).filter((x) => x !== f); }
  focus() { this.doc.activeElement = this; }
  blur() { if (this.doc.activeElement === this) this.doc.activeElement = null; }

  // laid out when it is in the page and nothing over it is `.hidden` — what getClientRects() tells a page
  getClientRects() {
    if (!this.isConnected || this.doc.unlaid) return [];
    for (let p = this; p instanceof Element; p = p.parentNode) if (p._classes().includes('hidden') || p.hidden) return [];
    return [this.getBoundingClientRect()];
  }
  getBoundingClientRect() {
    const r = this.doc.rect?.(this) || { top: 0, height: 0 };
    return { left: 0, width: 0, ...r, bottom: r.top + r.height, right: (r.left || 0) + (r.width || 0) };
  }
  get offsetHeight() { return this.getBoundingClientRect().height; }
  get offsetParent() { return this.getClientRects().length ? this.parentNode : null; }
  get scrollHeight() { return Math.max(this.clientHeight, this.doc.height?.(this) ?? 0); }
  get scrollTop() { return this._top; }
  set scrollTop(v) {
    const top = Math.max(0, Math.min(Number(v) || 0, this.scrollHeight - this.clientHeight));
    this._top = top;
    for (const f of this.listeners.scroll || []) f({ target: this }); // the browser rings `scroll` (a test calls it at once)
  }
  animate(frames, opts) {
    const a = { el: this, frames, opts, cancelled: false, cancel() { this.cancelled = true; }, addEventListener() {} };
    a.finished = new Promise((r) => { a.end = r; });
    this.doc.animations.push(a);
    return a;
  }
  getAnimations() { return this.doc.animations.filter((a) => a.el === this && !a.cancelled); }
}

function parseInto(parent, html) {
  const doc = parent.doc;
  const stack = [parent];
  const re = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>"'/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*)\s*(\/?)>|([^<]+|<)/g;
  for (const m of html.matchAll(re)) {
    const top = stack.at(-1);
    if (m[1]) { // a closing tag: up to its element
      const i = stack.findLastIndex((e, k) => k > 0 && e.tagName.toLowerCase() === m[1].toLowerCase());
      if (i > 0) stack.length = i;
    } else if (m[2]) {
      const el = doc.createElement(m[2]);
      for (const a of m[3].matchAll(/([^\s=>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) el.attrs.set(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
      top._put(el);
      if (!VOID.has(m[2].toLowerCase()) && !m[4]) stack.push(el);
    } else if (m[5]) top._put(new Text(doc, decode(m[5])));
  }
}

/** A page: `doc.root` is in it; `doc.animations` — every element.animate() since. */
export function miniDocument() {
  const doc = {
    animations: [], activeElement: null, hidden: false, listeners: {},
    createElement: (tag) => new Element(doc, tag),
    addEventListener(type, f) { (doc.listeners[type] ||= []).push(f); },
    removeEventListener() {},
    dispatchEvent() { return true; },
    getSelection: () => null,
    elementFromPoint: () => null,
  };
  doc.root = doc.createElement('body');
  doc.body = doc.root;
  return doc;
}
