import { api, esc, ic, popoverPlacement, tr } from './core.js';
import { hostHint, hostMatches } from './host-rules.js';

export function attachHostPick(input, { placeholder } = {}) {
  if (!input || input.closest('.host-pick')) return;
  const wrap = document.createElement('div');
  wrap.className = 'kbsel host-pick';
  input.replaceWith(wrap);
  wrap.append(input);
  const chev = document.createElement('button');
  chev.type = 'button';
  chev.className = 'host-chev';
  chev.tabIndex = -1;
  chev.setAttribute('aria-label', tr('known SSH hosts'));
  chev.innerHTML = ic('chevron', 12);
  const list = document.createElement('div');
  list.className = 'kbsel-list host-list';
  wrap.append(chev, list);
  input.setAttribute('autocomplete', 'off');
  let hosts = [];
  let shown = [];

  const isOpen = () => wrap.classList.contains('open');
  const close = () => wrap.classList.remove('open');
  const draw = (items) => {
    shown = items;
    const now = input.value.trim();
    list.innerHTML = items.map((h, i) => `<div class="kbsel-opt host-opt${h.host === now ? ' active' : ''}" data-i="${i}"><span class="host-name">${esc(h.host)}</span>`
      + `<span class="host-hint">${esc(hostHint(h, tr))}</span></div>`).join('');
  };
  const open = (all) => {
    const items = all ? hosts : hostMatches(hosts, input.value);
    if (!items.length) { close(); return; }
    draw(items);
    document.querySelectorAll('.kbsel.open').forEach((el) => { if (el !== wrap) el.classList.remove('open'); });
    wrap.classList.add('open');
    const place = popoverPlacement(input);
    list.classList.toggle('up', place.openUp);
    list.style.maxHeight = `${place.maxHeight}px`;
  };
  const pick = (h) => {
    input.value = h.host;
    close();
    // the forms listen to typing: the wizard drops an old check, the project page sees an unsaved change
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const hl = (step) => {
    const opts = [...list.querySelectorAll('.host-opt')];
    const at = opts.findIndex((o) => o.classList.contains('hl'));
    const next = opts[Math.max(0, Math.min(opts.length - 1, at + step))];
    opts.forEach((o) => o.classList.toggle('hl', o === next));
    next?.scrollIntoView?.({ block: 'nearest' });
  };

  input.addEventListener('focus', () => open(false));
  input.addEventListener('input', () => open(false));
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!isOpen()) open(true); else hl(e.key === 'ArrowDown' ? 1 : -1);
      e.preventDefault();
    } else if (e.key === 'Enter' && isOpen()) {
      const o = list.querySelector('.host-opt.hl');
      // ↵ picks a host and nothing else: the settings page saves the whole form on ↵ from a handler of this same field,
      if (o) { e.preventDefault(); e.stopImmediatePropagation(); pick(shown[Number(o.dataset.i)]); }
    }
  });
  // mousedown keeps the focus in the field; the click is cancelled too, or a <label> around the field passes it on
  list.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const o = e.target.closest('.host-opt');
    if (o) pick(shown[Number(o.dataset.i)]);
  });
  list.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  chev.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (isOpen()) { close(); return; }
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    open(true);
  });
  chev.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });

  api('GET', '/api/projects/ssh-hosts', null, { quiet: true }).then((r) => {
    hosts = Array.isArray(r?.hosts) ? r.hosts : [];
    if (!hosts.length) return;
    wrap.classList.add('has-hosts');
    if (placeholder) input.placeholder = placeholder;
    if (document.activeElement === input) open(false);
  }).catch(() => { /* no list — the field is typed into as before */ });
}
