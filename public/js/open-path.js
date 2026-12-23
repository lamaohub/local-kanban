import { api, tr } from './core.js';
import { refusalLine } from './unsaved.js';
import { styledAlert } from './sidebar.js';

const pathAt = (e) => { const el = e.target?.closest?.('.chat-path[data-path]'); return el && !el.closest('a') ? el : null; }; // inside a link the click is the link's
async function openPath(path) {
  try { await api('POST', '/api/open-path', { path }, { quiet: true }); } catch (e) { styledAlert(refusalLine('Could not open the path', e, tr)); }
}
export function wirePaths(doc = document) {
  doc.addEventListener('click', (e) => {
    const el = pathAt(e);
    if (el && String(doc.getSelection?.() ?? '') === '') openPath(el.dataset.path); // a path being selected to copy is not a click
  });
  doc.addEventListener('keydown', (e) => {
    const el = e.key === 'Enter' && pathAt(e);
    if (el) { e.preventDefault(); openPath(el.dataset.path); }
  });
  doc.addEventListener('pointerover', (e) => { const el = pathAt(e); if (el && !el.title) el.title = tr('Open on the computer'); });
}
