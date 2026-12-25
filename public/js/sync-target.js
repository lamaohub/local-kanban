import { api, tr } from './core.js';
import { styledConfirm } from './sidebar.js';

/** The question of the window and what stands under it, from the board's refusal (`reason: 'target-changed'`). */
export function targetQuestion({ from, to, issues_n: issues, boards_n: boards }) {
  const lines = [];
  if (issues) lines.push(`${from?.repo || '?'} → ${to.repo}`, `${tr('Tasks with an issue in the old repository')}: ${issues}`);
  if (boards) lines.push(`${from?.owner || '?'} → ${to.owner}`, `${tr('Projects with a board of the old owner')}: ${boards}`);
  lines.push('', `${tr('Another')} — ${tr('the board forgets the old numbers and makes new issues for the open tasks; what is on GitHub stays there as it is.')}`,
    '', `${tr('Renamed')} — ${tr('the numbers are kept, and changes go on to the same issues.')}`);
  return { title: tr(issues ? 'Is this another repository, or the old one renamed?' : 'Is this another owner, or the old one renamed?'), detail: lines.join('\n') };
}

/** Save the target; the board's answer, or null — the person took it back. Throws what the board refused. */
export async function saveSyncTarget(owner, repo) {
  try { return await api('POST', '/api/sync/config', { owner, repo }, { quiet: true }); }
  catch (e) {
    if (e.body?.reason !== 'target-changed') throw e;
    // the first button, the one Enter presses, is the one that never writes into somebody else's issues
    const { title, detail } = targetQuestion(e.body);
    const pick = await styledConfirm(title, { detail, okLabel: tr('Another'), alt: tr('Renamed') });
    if (!pick) return null;
    return api('POST', '/api/sync/config', { owner, repo, target: pick === 'alt' ? 'renamed' : 'other' }, { quiet: true });
  }
}
