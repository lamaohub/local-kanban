import { $, HEALTH, api, esc, state, tr } from './core.js';
import { permWords } from './health-rules.js';

let seq = 0;
let last = null;
let lastAt = 0;
const FRESH_MS = 30_000; // the board repaints Health on its events — the files are read again at most twice a minute

function findingHTML(w, showWhere) {
  return '<div class="hl-file hp-finding">'
    + `<span class="hl-file-path" title="${esc(w.head)}">${esc(w.head)}</span>`
    + `<span class="hl-file-kind">${esc(w.why)}${w.shared ? '' : `. <span class="hp-fix">${esc(w.fix)}</span>`}</span>`
    + (showWhere ? `<span class="hl-file-size">${esc(w.where)}</span>` : '') + '</div>';
}
const brokenHTML = (files) => files.filter((f) => f.broken)
  .map((f) => `<div class="hl-file"><span class="hl-file-path">${esc(f.path)}</span><span class="hl-file-kind hl-heavy">${esc(tr('could not read it: not JSON'))}</span></div>`).join('');
/** A block of one settings scope; `showWhere` — the file of each finding, where a block holds two (a project's shared and local
    settings). The advice shared by the allow rules is said once, under them. */
function blockHTML(name, sub, findings, files, showWhere) {
  const words = findings.map((f) => permWords(f, { tr }));
  const shared = [...new Set(words.filter((w) => w.shared).map((w) => w.fix))];
  const body = brokenHTML(files) + words.map((w) => findingHTML(w, showWhere)).join('')
    + shared.map((fix) => `<div class="hp-fix hp-advice">${esc(fix)}</div>`).join('');
  return '<div class="panel hl-list"><div class="hp-block">'
    + `<div class="hl-row"><span class="hl-main"><span class="hl-name">${esc(name)}</span>`
    + `<span class="hl-what">${sub ? `<span class="hl-size">${esc(sub)}</span>` : ''}${findings.length ? '' : `<span class="hl-state hl-ok">✓ ${esc(tr('nothing to look at'))}</span>`}</span></span></div>`
    + (body ? `<div class="hl-files">${body}</div>` : '') + '</div></div>';
}
function paint(box, tabs, d) {
  const mine = d.user.files.map((f) => f.path).join(', ');
  const withFindings = d.projects.filter((p) => p.findings.length || p.files.some((f) => f.broken));
  const quiet = d.projects.length - withFindings.length;
  box.innerHTML = `<div class="now-wrap hl-wrap" data-hp>${tabs}`
    + `<div class="hl-sum muted">${esc(tr('Which commands Claude Code runs without asking you, and what it may never read. An allow rule runs its commands unasked — in auto mode past its check too; a deny rule is a wall no mode goes through. The board only reads the settings: change them yourself.'))}</div>`
    + blockHTML(tr('Yours, in every project'), mine, d.user.findings, d.user.files, false)
    + withFindings.map((p) => blockHTML(p.name, p.files.map((f) => f.path.split('/').slice(-2).join('/')).join(', '), p.findings, p.files, true)).join('')
    + (quiet ? `<div class="hl-sum muted">${esc(tr('Projects with nothing to look at'))}: ${quiet}</div>` : '')
    + '</div>';
}

/** `still()` — whether this tab is still the one in sight: the person may switch while the files are read. */
export async function renderPerms(tabs, still = () => true) {
  const my = ++seq;
  const box = $('health');
  if (last && Date.now() - lastAt < FRESH_MS) { if (!box.querySelector('[data-hp]')) paint(box, tabs, last); return; }
  if (last) paint(box, tabs, last);
  else box.innerHTML = `<div class="now-wrap hl-wrap">${tabs}<div class="muted">${esc(tr('Reading the settings of Claude Code…'))}</div></div>`;
  let d;
  try { d = await api('GET', '/api/health/permissions', undefined, { quiet: true }); } catch {
    if (my === seq && state.slug === HEALTH && still() && !last) box.innerHTML = `<div class="now-wrap hl-wrap">${tabs}<div class="muted">${esc(tr('Could not read the settings of Claude Code.'))}</div></div>`;
    return;
  }
  last = d;
  lastAt = Date.now();
  if (my !== seq || state.slug !== HEALTH || !still()) return;
  paint(box, tabs, d);
}
export const stopPerms = () => { seq += 1; };
