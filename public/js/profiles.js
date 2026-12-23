import { api, esc, seg, tr } from './core.js';
import { buildSelect } from './board.js';
import { EFFORTS, EFFORT_LABELS } from './launch-rules.js';
import { MODELS } from './chat-models.js';
import { refusalLine } from './unsaved.js';

export const KEEP = '***';
const ARTIFACT_VAR = 'CLAUDE_CODE_DISABLE_ARTIFACT';
const envNames = (p) => (p.env || []).filter((k) => k !== ARTIFACT_VAR);
let cache = { at: 0, list: [], known: {}, failed: false };
/** The profiles (names of their variables only), asked again after 10 s. */
export async function profiles(force = false) {
  if (force || Date.now() - cache.at > 10_000) {
    try {
      const r = await api('GET', '/api/profiles', undefined, { quiet: true });
      cache = { at: Date.now(), list: r.profiles || [], known: { default: r.default ?? null, servers: r.servers || [], plugins: r.plugins || [] }, failed: false };
    } catch { cache.at = Date.now(); cache.failed = true; }
  }
  return cache.list;
}
export const profilesFailed = () => cache.failed;
export const namesOf = (text) => [...new Set(String(text || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];

/** Lines «NAME=value» of the editor → {NAME: value}; a line «NAME=•••» keeps the stored value. */
export function envOf(text) {
  const env = {};
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    const k = (at < 0 ? line : line.slice(0, at)).trim();
    const v = at < 0 ? '' : line.slice(at + 1);
    env[k] = v.trim() === '•••' ? KEEP : v;
  }
  return env;
}

const row = (p) => `<div class="pf-row" data-id="${p.id || ''}">`
  + `<input class="pf-name" maxlength="40" value="${esc(p.name || '')}" placeholder="${esc(tr('name, e.g. Sonnet for simple work'))}">`
  + `<button type="button" class="btn-icon pf-del" title="${esc(tr('Remove'))}">✕</button>`
  + `<input class="pf-model" list="pf-models" value="${esc(p.model || '')}" placeholder="${esc(tr('model — as Claude Code is set'))}">`
  + `<div class="kbsel pf-effort" data-value="${esc(p.effort || '')}"></div>`
  + `<textarea class="pf-env" rows="2" placeholder="ANTHROPIC_BASE_URL=https://…&#10;ANTHROPIC_AUTH_TOKEN=…">${esc(envNames(p).map((k) => `${k}=•••`).join('\n'))}</textarea>`
  + `<label class="pf-check"><input type="checkbox" class="pf-mcp-only"${Array.isArray(p.mcp) ? ' checked' : ''}> ${esc(tr('Only these MCP servers'))}</label>`
  + `<input class="pf-mcp" value="${esc((p.mcp || []).join(', '))}" placeholder="playwright, …"${Array.isArray(p.mcp) ? '' : ' disabled'}>`
  + `<label class="pf-check"><input type="checkbox" class="pf-art"${p.artifacts === false ? '' : ' checked'}> ${esc(tr('Page publishing (Artifact)'))}</label>`
  + `<span class="pf-label">${esc(tr('Plugins switched off'))}</span>`
  + `<input class="pf-plugins" value="${esc((p.plugins_off || []).join(', '))}" placeholder="${esc(tr('plugins to switch off, e.g. figma@claude-plugins-official'))}">`
  + `<div class="pf-btns"><button type="button" class="btn-ghost pf-save">${esc(tr('Save'))}</button><span class="pf-said muted" role="status"></span></div></div>`;

const rowValues = (el) => JSON.stringify([el.querySelector('.pf-name').value, el.querySelector('.pf-model').value, el.querySelector('.pf-effort').dataset.value || '', el.querySelector('.pf-env').value,
  Boolean(el.querySelector('.pf-mcp-only').checked), el.querySelector('.pf-mcp').value, el.querySelector('.pf-plugins').value, Boolean(el.querySelector('.pf-art').checked)]);
export function profilesDirty() {
  const box = document.getElementById('pf-box');
  return Boolean(box) && [...box.querySelectorAll('.pf-row')].some((el) => el.dataset.saved !== undefined && rowValues(el) !== el.dataset.saved);
}

export async function renderProfiles(box, { noDefault = false } = {}) {
  const drawn = Boolean(box.firstElementChild);
  const list = await profiles(true);
  if (!box.isConnected) return true;
  if (drawn && (profilesDirty() || box.contains(document.activeElement))) return false;
  box.innerHTML = `<div class="pf-hint muted">${esc(tr('A model, how hard Claude thinks and the environment of a start — a project starts its tasks with its own, a task may pick another. The values of the variables stay on this computer: the page shows only their names, Claude gets them from a settings file, never on a command line. Not for the Claude app — it takes no settings.'))}</div>`
    + `<datalist id="pf-models">${MODELS.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</datalist>`
    + (noDefault ? '' : `<div class="pf-default-row"><span>${esc(tr('The board\'s profile — for projects without one of their own:'))}</span><div class="kbsel pf-default"></div><span class="pf-default-said muted" role="status"></span></div>`)
    + `<div class="pf-list">${list.map(row).join('')}</div>`
    + `<div class="pf-hint muted">${esc(tr('MCP servers on this computer:'))} ${esc((cache.known.servers || []).join(', ') || '—')}. ${esc(tr('Plugins:'))} ${esc((cache.known.plugins || []).join(', ') || '—')}. ${esc(tr('Claude in Chrome is not one of them and stays on.'))}</div>`
    + `<button type="button" class="btn-ghost" id="pf-add">${esc(tr('Add a profile'))}</button>`;
  const wireRow = (el) => {
    const effort = el.querySelector('.pf-effort');
    buildSelect(effort, { value: effort.dataset.value || '', options: [{ value: '', label: tr('As the page says') }, ...EFFORTS.map((v) => ({ value: v, label: tr(EFFORT_LABELS[v]) }))], onChange: (v) => { effort.dataset.value = v; } });
    const said = (s) => { el.querySelector('.pf-said').textContent = s; };
    const only = el.querySelector('.pf-mcp-only');
    only.onchange = () => { el.querySelector('.pf-mcp').disabled = !only.checked; };
    el.dataset.saved = rowValues(el);
    const save = el.querySelector('.pf-save');
    let saving = false; // not `disabled`: Chrome takes the focus off a disabled button, and the editor nobody is in was drawn anew by the save's own event — «Saved ✓» was gone in 0.2 s
    save.onclick = async () => {
      if (saving) return;
      const env = envOf(el.querySelector('.pf-env').value);
      const typedOff = Object.hasOwn(env, ARTIFACT_VAR);
      delete env[ARTIFACT_VAR];
      const body = { name: el.querySelector('.pf-name').value, model: el.querySelector('.pf-model').value, effort: effort.dataset.value || '', env,
        mcp: only.checked ? namesOf(el.querySelector('.pf-mcp').value) : null, plugins_off: namesOf(el.querySelector('.pf-plugins').value), artifacts: el.querySelector('.pf-art').checked && !typedOff };
      const sent = JSON.parse(rowValues(el));
      saving = true;
      try {
        const saved = el.dataset.id ? await api('PATCH', `/api/profiles/${seg(el.dataset.id)}`, body, { quiet: true }) : await api('POST', '/api/profiles', body, { quiet: true });
        el.dataset.id = saved.id;
        const art = el.querySelector('.pf-art');
        const envField = el.querySelector('.pf-env');
        const [ENV, ART] = [3, 7]; // their places in rowValues
        if (Boolean(art.checked) === sent[ART]) art.checked = saved.artifacts !== false;
        const names = envNames(saved).map((k) => `${k}=•••`).join('\n');
        if (envField.value === sent[ENV]) envField.value = names;
        sent[ENV] = names;
        sent[ART] = saved.artifacts !== false;
        el.dataset.saved = JSON.stringify(sent);
        cache.at = 0;
        said(tr(rowValues(el) === el.dataset.saved ? 'Saved ✓' : 'saved without what you typed since — save again'));
      } catch (e) { said(refusalLine(tr('Not saved'), e, tr)); } finally { saving = false; }
    };
    el.querySelector('.pf-del').onclick = async () => {
      if (el.dataset.id) { try { await api('DELETE', `/api/profiles/${seg(el.dataset.id)}`, undefined, { quiet: true }); cache.at = 0; } catch (e) { said(refusalLine(tr('Not removed'), e, tr)); return; } }
      el.remove();
    };
  };
  box.querySelectorAll('.pf-row').forEach(wireRow);
  const drawDefault = () => buildProfileSelect(box.querySelector('.pf-default'), cache.known.default, tr('None — as the page says'), async (id) => {
    const said = box.querySelector('.pf-default-said');
    try { await api('PUT', '/api/profiles/default', { profile: id }, { quiet: true }); cache.at = 0; said.textContent = tr('Saved ✓'); } catch (e) { said.textContent = refusalLine(tr('Not saved'), e, tr); }
  });
  if (!noDefault) drawDefault();
  box.querySelector('#pf-add').onclick = () => {
    box.querySelector('.pf-list').insertAdjacentHTML('beforeend', row({}));
    const el = box.querySelector('.pf-list').lastElementChild;
    wireRow(el);
    el.querySelector('.pf-name').focus();
  };
}

export const boardProfile = () => cache.known.default ?? null;
/** A select of profiles on `host`: `none` — the label of «no profile of its own» (a function: asked once the list is in). */
export async function buildProfileSelect(host, value, none, onChange) {
  const list = await profiles();
  if (typeof none === 'function') none = none();
  if (!host.isConnected) return list;
  buildSelect(host, { value: value == null ? '' : String(value), options: [{ value: '', label: none }, ...list.map((p) => ({ value: String(p.id), label: p.name }))], onChange: (v) => onChange(v === '' ? null : Number(v)) });
  host.dataset.value = value == null ? '' : String(value);
  return list;
}
