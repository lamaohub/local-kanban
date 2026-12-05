// full-screen card at 45 — the palette opened UNDER the card, and no label could be set from it (Playwright: «textarea
// intercepts pointer events», Chromium and WebKit at 390 and 320, and the full-screen card at 1280). Checked by a real
// click in both engines; here — the rule: every popover the card opens into body stands over every form of the card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../public/${rel}`, import.meta.url), 'utf8');
const css = read('style.css').replace(/\/\*[\s\S]*?\*\//g, '');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rule = (sel) => {
  const m = css.match(new RegExp(`(?:^|\\n)[ \\t]*${esc(sel)} \\{([^}]*)\\}`));
  assert.ok(m, `${sel} has no rule of its own`);
  return m[1];
};
const z = (sel) => {
  const v = rule(sel).match(/z-index:\s*(-?\d+)/)?.[1];
  assert.ok(v !== undefined, `${sel} has no z-index`);
  return Number(v);
};

// the card in the forms that stand over the page: on a phone, and on the full screen
const CARD = ['html[data-design="v3"] .drawer:not(.drawer-full):not(.drawer-ghost)', '.drawer.drawer-full'];
// what the card opens into body: [class, the module that appends it]
const POPOVERS = [
  ['lbl-picker', 'js/drawer.js'], // the label palette
  ['drawer-menu-pop', 'js/drawer.js'],
  ['return-pop', 'js/drawer.js'], // ↩ back to work
  ['at-picker', 'js/at-picker.js'], // «@» in the description and the comments
  ['modal-overlay', 'js/drawer.js'], // the link picker, confirmations
];

test('every popover a card opens into body stands over the card, on a phone and on the full screen', () => {
  const card = Math.max(...CARD.map(z));
  for (const [cls, mod] of POPOVERS) {
    assert.match(read(mod), new RegExp(`className = '${esc(cls)}'`), `${mod} no longer makes .${cls} — the list here is stale`);
    assert.ok(z(`.${cls}`) > card, `.${cls} (z ${z(`.${cls}`)}) opens under the card (z ${card}) — nothing in it can be clicked`);
    // and no later rule aimed at the popover itself (a v3 override, an #id) puts it back under the card
    for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const sels = m[1].split(',').map((x) => x.trim());
      const v = m[2].match(/z-index:\s*([^;}\s]+)/)?.[1]; // a var() is not read here: it has to be a number to be checked
      if (v === undefined || !sels.some((x) => new RegExp(`(\\.${esc(cls)}|#${esc(cls)})$`).test(x))) continue;
      assert.ok(Number(v) > card, `${m[1].trim()} sets z ${v} on .${cls}, under the card (z ${card})`);
    }
  }
});
