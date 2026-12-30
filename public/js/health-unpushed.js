import { $, HEALTH, api, esc, ic, state, tr } from './core.js';
import { keepFocus } from './now.js';
import { plural } from './settings.js';
import { selectProject } from './sidebar.js';
import { refusalLine } from './unsaved.js';
import { openDrawer } from './drawer.js';
import { STATUS_LABELS } from './sse.js';
import { day, hhmm } from './health-stands.js';
import { unpushedGroups, unpushedWords, walkBarHTML } from './health-rules.js';

const POLL_MS = 2000; // while the walk runs
const REASK_MS = 30_000; // the board repaints Health on its events — a finished picture is not asked for on each
let last = null;
let drawnSig = '';
let poll = null;
let seq = 0;
let askedAt = 0;
const opened = new Set(); // kept through repaints

const count = (n, one, many) => `${n} ${plural(n, one, many)}`;
const bar = (done, total) => walkBarHTML(esc(tr('Comparing the branches with main…')), done, total);

function branchHTML(b, repo) {
  const more = b.commits.length ? (b.lost ?? b.n) - b.commits.length : 0;
  const key = b.key ? `<a class="hl-fix-key" href="#" data-key="${esc(b.key)}">${esc(b.key)}</a> ${esc(STATUS_LABELS[b.task?.status] || b.task?.status || '')}` : '';
  const facts = [b.main ? `<span class="hl-heavy">${esc(tr('the main branch is ahead of GitHub'))}</span>` : '', key, repo ? esc(b.repo_name) : ''].filter(Boolean).join(' · ');
  return `<div class="hl-file up-branch"><span class="hl-file-path">${esc(b.branch)}</span>`
    + `<span class="hl-file-kind">${facts ? `<span class="up-commit">${facts}</span>` : ''}`
    + b.commits.map((c) => `<span class="up-commit">${esc(c.title)}</span>`).join('')
    + `${more > 0 ? `<span class="up-commit">${esc(tr('and more'))}: ${more}</span>` : ''}</span>`
    + `<span class="hl-file-size">${esc(unpushedWords(b, { tr, plural }))}${b.at ? ` · ${esc(day(b.at))}` : ''}</span></div>`;
}
function foldHTML(id, name, what, start, body) {
  return `<details class="hl-proj" data-up="${esc(id)}"${opened.has(id) ? ' open' : ''}><summary class="hl-row">${ic('chevron', 13)}`
    + `<span class="hl-main">${name}<span class="hl-what">${what}</span></span>${start ? `<span class="hl-start st-size">${esc(start)}</span>` : ''}</summary>`
    + `<div class="hl-files">${body}</div></details>`;
}
const nameHTML = (name, slug) => (slug ? `<a class="hl-name" href="#" data-slug="${esc(slug)}">${esc(name)}</a>` : `<span class="hl-name">${esc(name)}</span>`);
const rowHTML = (name, slug, what, start = '') => `<div class="hl-row"><span class="hl-main">${nameHTML(name, slug)}<span class="hl-what">${what}</span></span>${start ? `<span class="hl-start st-size">${esc(start)}</span>` : ''}</div>`;
function sectionHTML(head, n, rows, hint = '') {
  if (!n) return '';
  return `<div class="hl-sec-h">${esc(tr(head))} <span class="hl-sec-n">${n}</span></div>${hint ? `<div class="muted hl-hint st-hint">${esc(tr(hint))}</div>` : ''}<div class="panel hl-list up-list">${rows}</div>`;
}

function paint(d, tabs) {
  const g = unpushedGroups(d);
  const several = new Set(d.branches.map((b) => b.top)).size > 1;
  const head = '<div class="panel hl-norms">'
    + `<div class="hl-h">${esc(tr('Not on GitHub'))}<button type="button" class="btn-ghost up-again"${d.running ? ' disabled' : ''}>${esc(tr('Check again'))}</button></div>`
    + `<div class="muted hl-hint">${esc(tr('Commits that are only on this computer: no branch of the remote holds them. The board reads git itself — no Claude, no tokens, no network; what is on GitHub is known as of the last push or fetch from here. Changes not committed are not counted.'))}</div>`
    + `${d.running ? bar(d.done, d.total) : `<div class="hl-sum muted">${esc(d.error ? `${tr('Could not look at the branches')}: ${d.error}` : `${tr('Looked at')} ${hhmm(d.at)}`)}</div>`}</div>`;
  const alone = g.alone.map((r) => rowHTML(r.project?.name || r.name, r.project?.slug, `<span>${esc(tr(r.remote === 'none' ? 'no GitHub repository' : 'nothing was ever pushed'))}</span>`
    + `${r.commits === null ? '' : `<span>${esc(count(r.commits, 'commit', 'commits'))}</span>`}`, r.at ? day(r.at) : '')).join('');
  const groups = g.groups.map((x) => foldHTML(x.id, nameHTML(x.name, x.slug),
    `<span>${esc(count(x.branches.length, 'branch', 'branches'))}</span><span>${esc(count(x.commits, 'commit', 'commits'))}</span>${x.main ? `<span class="hl-heavy">${esc(tr('the main branch is ahead of GitHub'))}</span>` : ''}`,
    x.at ? day(x.at) : '', x.branches.map((b) => branchHTML(b, several && b.repo_name !== x.name)).join(''))).join('');
  const fold = (id, head, why, list) => (list.length ? `<div class="panel hl-list">${foldHTML(id, `<span class="hl-name">${esc(tr(head))}</span>`,
    `<span>${esc(count(list.length, 'branch', 'branches'))}</span><span>${esc(tr(why))}</span>`, '', list.map((b) => branchHTML(b, several)).join(''))}</div>` : '');
  const likely = fold('likely', 'Most likely in main', 'main has commits of the same titles, with other changes: look before deleting', g.likely);
  const landed = fold('landed', 'Already in main', 'never pushed, but main holds every change of theirs: nothing to push', g.landed);
  const nogit = d.nogit.length ? `<div class="panel hl-list">${foldHTML('nogit', `<span class="hl-name">${esc(tr('Projects without git'))}</span>`,
    `<span>${esc(count(d.nogit.length, 'project', 'projects'))}</span><span>${esc(tr('no history and no copy on GitHub'))}</span>`, '',
    d.nogit.map((p) => `<div class="hl-file"><span>${nameHTML(p.name, p.slug)}</span>${p.unread ? `<span class="hl-file-kind">${esc(tr('git did not answer for this folder'))}</span>` : ''}</div>`).join(''))}</div>` : '';
  const box = $('health');
  keepFocus(box, () => {
    box.innerHTML = `<div class="now-wrap hl-wrap">${tabs}${head}`
      + sectionHTML('No copy on GitHub at all', g.alone.length, alone)
      + sectionHTML('Branches with work only here', g.groups.reduce((n, x) => n + x.branches.length, 0), groups)
      + sectionHTML('Git did not answer', g.unread.length, g.unread.map((r) => rowHTML(r.project?.name || r.name, r.project?.slug, `<span>${esc(r.top)}</span>`)).join(''))
      + (!d.running && !d.error && !g.alone.length && !g.groups.length && !g.likely.length && !g.unread.length ? `<div class="hl-sum muted">${esc(tr('Every commit of the projects is on GitHub.'))}</div>` : '')
      + likely + landed + nogit
      + (g.clean ? `<div class="hl-sum muted">${esc(tr('Repositories with everything on GitHub'))}: ${g.clean}</div>` : '') + '</div>';
  });
  box.querySelectorAll('details[data-up]').forEach((el) => { el.ontoggle = () => { if (el.open) opened.add(el.dataset.up); else opened.delete(el.dataset.up); }; });
  box.querySelectorAll('a.hl-name').forEach((a) => { a.onclick = (e) => { e.preventDefault(); e.stopPropagation(); selectProject(a.dataset.slug); }; });
  box.querySelectorAll('a.hl-fix-key').forEach((a) => { a.onclick = (e) => { e.preventDefault(); openDrawer(a.dataset.key); }; });
  box.querySelector('.up-again').onclick = (e) => { e.currentTarget.disabled = true; renderUnpushed(tabs, stillHere, { force: true }); };
}
let stillHere = () => true;

/** `still()` — whether this tab is still the one in sight when the answer comes. */
export async function renderUnpushed(tabs, still = () => true, { force = false } = {}) {
  stillHere = still;
  const box = $('health');
  const drawn = () => Boolean(box.querySelector('.up-again'));
  if (!force && last && !last.running && Date.now() - askedAt < REASK_MS) { if (!drawn()) paint(last, tabs); return; }
  clearTimeout(poll);
  const my = ++seq;
  askedAt = Date.now();
  if (!drawn()) { if (last) paint(last, tabs); else box.innerHTML = `<div class="now-wrap hl-wrap">${tabs}${bar(0, 0)}</div>`; }
  let d;
  try { d = await api('GET', `/api/health/unpushed${force ? '?refresh=1' : ''}`, undefined, { quiet: true }); } catch (e) {
    if (my !== seq || !still()) return;
    askedAt = 0; // the next look asks again
    if (!last) box.innerHTML = `<div class="now-wrap hl-wrap">${tabs}<div class="muted">${esc(refusalLine('Could not look at the branches', e, tr))}</div></div>`;
    else { const b = box.querySelector('.up-again'); if (b) b.disabled = false; }
    return;
  }
  if (my !== seq || !still()) return;
  last = d;
  const sig = JSON.stringify(d);
  if (sig !== drawnSig || !drawn()) { drawnSig = sig; paint(d, tabs); }
  // a refresh asked for within 15 s of the last one starts no walk: the same picture comes back, and the button with it
  else { const b = box.querySelector('.up-again'); if (b) b.disabled = d.running; }
  if (d.running) poll = setTimeout(() => { if (still() && drawn()) renderUnpushed(tabs, still).catch(() => {}); }, POLL_MS);
}
/** The section was left: no more asking. */
export function stopUnpushed() { clearTimeout(poll); seq += 1; }
