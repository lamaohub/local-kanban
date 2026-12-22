import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('public/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel, has = '') => {
  const at = css.split('\n').findIndex((l) => l.startsWith(`${sel} {`) && l.includes(has));
  assert.ok(at >= 0, `no rule ${sel}`);
  return css.split('\n').slice(at).join('\n').split('}')[0];
};
const px = (body, re) => Number(re.exec(body)?.[1]);

test('the title, the search, the columns, their cards and every section start at one line', () => {
  const v3 = (s) => rule(`html[data-design="v3"] ${s}`, 'padding');
  const edge = px(v3('.topbar'), /padding: \d+px (\d+)px/);
  assert.equal(edge, 24);
  assert.equal(px(v3('.toolbar'), /padding: \d+px (\d+)px/), edge, 'the search');
  const board = px(v3('.board'), /padding-left: (\d+)px/);
  assert.equal(board + px(v3('.col-head'), /padding: \d+px (\d+)px/), edge, 'the dot of a column');
  assert.equal(board + px(v3('.col-body'), /padding: \d+px (\d+)px/), edge, 'the cards');
  for (const s of ['.dashboard', '.now-view', '.now-view.now-terms', '.projset-view']) {
    assert.equal(px(rule(s), /padding: \d+px (\d+)px/), edge, s);
  }
});

test('on a phone the dashboard and the settings of a project are as wide as the sections', () => {
  assert.match(css, /\.now-view, \.dashboard \{ padding: 10px 8px 40px; \}/);
  const base = css.indexOf('.projset-view { flex: 1;');
  const phone = css.indexOf('@media (max-width: 760px) { .projset-view { padding: 10px 8px 40px; } }');
  assert.ok(base >= 0 && phone > base, 'the phone rule stands before the base one and loses to it');
});

test('a row of Settings loses its line only as the first one — not as the first of its tag', () => {
  assert.doesNotMatch(css, /\.set-row:first-of-type/);
  assert.match(css, /\.sm-h \+ \.set-row, \.set-row:first-child \{ border-top: none; padding-top: 0; \}/);
});

test('titles in lists start at one line whatever the key', () => {
  assert.match(rule('.wr-key, .now-key'), /min-width: \d+px/);
});

test('the arrow of a list is an icon, not a glyph that comes out as a dot', () => {
  for (const f of ['public/js/board.js', 'public/js/project.js', 'public/js/host-pick.js']) {
    assert.doesNotMatch(read(f), />▾<|= '▾'/, f);
  }
  assert.doesNotMatch(css, /(sm-more|wait-sec) > summary::before \{ content: '▸'/);
  assert.match(css, /--chevron: url\("data:image\/svg\+xml/);
  const icon = /chevron: '([^']+)'/.exec(read('public/js/core.js'))[1];
  assert.ok(css.includes(`d='${icon}'`), 'the mask and the icon of the registry are two different arrows');
});

test('empty rows of labels and links take no gap in a card; the main button has the font of the page', () => {
  assert.match(css, /\.meta-row > :empty \{ display: none; \}/);
  assert.match(rule('.btn-primary'), /font: inherit/);
});
