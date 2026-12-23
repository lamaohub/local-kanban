import { $, PROFILES, api, esc, seg, state, tr } from './core.js';
import { buildSelect } from './board.js';
import { openDrawer } from './drawer.js';
import { boardProfile, buildProfileSelect, profiles, profilesDirty, profilesFailed, renderProfiles } from './profiles.js';
import { keepsOf, projectProfiles, tuneProject, tuneStage } from './profiles-rules.js';
import { selectProject, styledAlert, styledConfirm } from './sidebar.js';
import { STATUS_LABELS, launchInClaude, taskPromptText } from './sse.js';
import { refusalLine } from './unsaved.js';
import { localStore } from './store.js';

const PICK_KEY = 'kb.ui.tuneProject';
let topSig = '';
let editorSig = '';
let editorOld = false;
let savedAt = 0; // when the board's profile was last saved here: the event of that very save draws the top anew
const SAVED_MS = 3000;
let tuning = false;

/** What a profile leaves a Claude, in words: «MCP: playwright · plugins off: figma@… · pages: off». */
export function keepsWords(p) {
  const k = keepsOf(p);
  if (!k) return tr('everything: all MCP servers, all plugins, page publishing');
  const bits = [`${tr('MCP')}: ${k.mcp === null ? tr('all') : k.mcp.length ? k.mcp.join(', ') : tr('none')}`];
  if (k.off.length) bits.push(`${tr('plugins off')}: ${k.off.join(', ')}`);
  bits.push(`${tr('page publishing')}: ${k.artifacts ? tr('on') : tr('off')}`);
  if (k.extra.length) bits.push(k.extra.join(', '));
  return bits.join(' · ');
}

const projectRow = (r) => `<div class="pv-proj" data-slug="${esc(r.slug)}">`
  + `<span class="pv-pname">${esc(r.name)}${r.path ? '' : ` <span class="muted">${esc(tr('no folder'))}</span>`}</span>`
  + `<div class="kbsel pv-psel" data-slug="${esc(r.slug)}"></div>`
  + `<span class="pv-pkeeps muted">${esc(keepsWords(r.profile))}</span></div>`;

function tuneHTML(task) {
  const stage = tuneStage(task);
  if (!stage) return '';
  const key = `<button type="button" class="link-btn pv-tune-key" data-key="${esc(task.key)}">${esc(task.key)}</button>`;
  const words = { todo: tr('waits for a start — the button starts it'), working: tr('Claude is setting the profiles up'), review: tr('waits for your review') }[stage];
  return `<div class="pv-tune-state">${key} · ${esc(STATUS_LABELS[task.status] || task.status)} · ${esc(words)}</div>`;
}

async function tune(btn) {
  if (tuning) return;
  tuning = true;
  btn.disabled = true;
  const slug = $('profiles').querySelector('.pv-tune-proj')?.dataset.value || '';
  try {
    let r;
    try { r = await api('POST', '/api/profiles/tune', { project: slug }, { quiet: true }); } catch (e) {
      const b = e.body || {};
      if ((b.reason === 'review' || b.reason === 'working') && b.key) {
        const say = b.reason === 'review' ? tr('The last set-up of the profiles waits for your review') : tr('Claude is setting the profiles up already');
        styledConfirm(`${say}: ${b.key}.`, { okLabel: `${tr('Open')} ${b.key}` }).then((ok) => { if (ok) openDrawer(b.key); });
      } else styledAlert(refusalLine('Could not open the task', e, tr));
      return;
    }
    await launchInClaude({ text: taskPromptText(r.key), project: r.slug || slug, keys: [r.key], btn });
  } finally {
    tuning = false;
    btn.disabled = false;
  }
  renderProfilesView().catch(() => {});
}

/** Draw the section; `opening` — it has just been opened (the editor is drawn anew). */
export async function renderProfilesView(opening = false) {
  const box = $('profiles');
  if (!box) return;
  let task = null;
  const [list] = await Promise.all([profiles(true),
    api('GET', '/api/profiles/tune', undefined, { quiet: true }).then((t) => { task = t.task || null; }).catch(() => {})]);
  if (state.slug !== PROFILES) return;
  if (profilesFailed()) {
    if (!box.querySelector('.pv-top')) box.innerHTML = `<div class="now-wrap pv-wrap"><div class="muted pv-fail">${esc(tr('The board did not answer — the profiles could not be read. They are read again with the next change on the board.'))}</div></div>`;
    return;
  }
  const boardId = boardProfile();
  const rows = projectProfiles(state.projects, list, boardId);
  // an editor with edits not saved survives leaving the section and coming back (the box is only hidden meanwhile);
  // a reload of the tab asks first (hasUnsavedInput → profilesDirty)
  const keepEditor = Boolean(box.querySelector('.pv-top')) && profilesDirty();
  if (!box.querySelector('.pv-top') || (opening && !keepEditor)) {
    box.innerHTML = `<div class="now-wrap pv-wrap"><div class="pv-top"></div>`
      + `<div class="pv-sec pv-editor"><div class="pv-h">${esc(tr('Profiles'))}</div><div id="pf-box" class="pf-box"></div></div></div>`;
    editorSig = '';
    editorOld = true;
  }
  if (opening) topSig = '';
  const sig = JSON.stringify([list, boardId, rows.map((r) => [r.slug, r.name, r.own, r.path]), task]);
  if (sig !== topSig) { topSig = sig; paintTop(box.querySelector('.pv-top'), list, boardId, rows, task); }
  const pf = box.querySelector('#pf-box');
  const eSig = JSON.stringify(list);
  const typing = pf.contains(document.activeElement);
  // from elsewhere gave the very list the editor was drawn from, and it went on showing what the board no longer had
  if (eSig !== editorSig) { editorOld = true; editorSig = eSig; }
  if (editorOld && (!pf.firstElementChild || (!profilesDirty() && !typing))) {
    editorOld = false;
    renderProfiles(pf, { noDefault: true }).then((drawn) => { if (drawn === false) editorOld = true; });
  }
}

let shownTop = null;
const backToBoard = () => { savedAt = 0; if (shownTop) paintTop(...shownTop); };

function paintTop(top, list, boardId, rows, task) {
  shownTop = [top, list, boardId, rows, task];
  const board = list.find((p) => p.id === boardId) || null;
  const noFolder = !rows.some((r) => r.path);
  top.innerHTML = `<div class="pv-hint muted">${esc(tr('A profile decides which MCP servers, plugins and page publishing a Claude the board starts gets. Their descriptions travel in every request of a session — what a project does not use costs money and room in the context. Sessions you open outside the board are not touched.'))}</div>`
    + `<div class="pv-sec"><div class="pv-h">${esc(tr('The board\'s profile'))}</div>`
    + `<div class="pv-line"><span class="pv-lab">${esc(tr('for every project without one of its own'))}</span><div class="kbsel pv-default"></div><span class="pv-said muted" role="status"></span></div>`
    + `<div class="pv-keeps muted">${esc(keepsWords(board))}</div></div>`
    + `<div class="pv-sec"><div class="pv-h">${esc(tr('Set up with Claude'))}</div>`
    + `<div class="pv-hint muted">${esc(tr('Claude counts in your sessions of the last 30 days which MCP servers, plugins and page publishing each project really uses, and sets the profiles: a lean one for the board, one of their own for projects with tools of their own, one without limits for the rare case. Press again later to bring them up to date.'))}</div>`
    + (noFolder ? `<div class="muted">${esc(tr('Claude starts in the folder of a project — give a project a folder first.'))}</div>`
      : `<div class="pv-line"><span class="pv-lab">${esc(tr('the task goes to'))}</span><div class="kbsel pv-tune-proj"></div><button type="button" class="btn-primary pv-tune">${esc(tr('Set up with Claude'))}</button></div>`)
    + tuneHTML(task) + '</div>'
    + `<div class="pv-sec"><div class="pv-h">${esc(tr('Projects'))} <span class="muted">${rows.length}</span></div>`
    + (list.length ? '' : `<div class="muted">${esc(tr('No profiles yet — every project starts with everything. «Set up with Claude» makes them, or add one below.'))}</div>`)
    + `<div class="pv-projs">${rows.map(projectRow).join('')}</div></div>`;
  // the board's profile
  const said = () => $('profiles').querySelector('.pv-said') || {}; // the one on the page now: the save's own event draws the top anew
  if (Date.now() - savedAt < SAVED_MS) said().textContent = tr('Saved ✓');
  buildProfileSelect(top.querySelector('.pv-default'), boardId, tr('None — everything'), async (id) => {
    try {
      await api('PUT', '/api/profiles/default', { profile: id }, { quiet: true });
      savedAt = Date.now();
      said().textContent = tr('Saved ✓');
    } catch (e) { backToBoard(); said().textContent = refusalLine(tr('Not saved'), e, tr); }
  });
  // «Set up with Claude»
  const pick = top.querySelector('.pv-tune-proj');
  if (pick) {
    const value = tuneProject(rows, localStore.getItem(PICK_KEY), localStore.getItem('kb.ui.lastProject'));
    buildSelect(pick, { value, search: rows.length > 8, options: rows.filter((r) => r.path).map((r) => ({ value: r.slug, label: r.name })), onChange: (v) => { pick.dataset.value = v; localStore.setItem(PICK_KEY, v); } });
    top.querySelector('.pv-tune').onclick = (e) => tune(e.currentTarget);
  }
  top.querySelector('.pv-tune-key')?.addEventListener('click', (e) => openDrawer(e.currentTarget.dataset.key));
  // each project
  const boardName = () => (list.find((p) => p.id === boardId) ? `${tr('The board\'s profile')} · ${list.find((p) => p.id === boardId).name}` : tr('The board\'s profile · none'));
  for (const el of top.querySelectorAll('.pv-psel')) {
    const r = rows.find((x) => x.slug === el.dataset.slug);
    buildProfileSelect(el, r.own, boardName, async (id) => {
      try { await api('PATCH', `/api/projects/${seg(r.slug)}`, { profile_id: id }, { quiet: true }); } catch (e) { styledAlert(refusalLine('Not saved', e, tr)); backToBoard(); }
    });
  }
}

/** Settings → Claude Code: the editor lives in the section now — a button there opens it. */
export const openProfilesSection = () => selectProject(PROFILES);
