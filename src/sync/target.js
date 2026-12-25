
import { db, enqueue, kvGet, kvSet, resolveErrors } from '../db.js';

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase(); // GitHub does not tell the case of names apart
const ISSUE_URL = /^(https?:\/\/[^/]+\/)([^/]+\/[^/]+)(\/issues\/\d+)$/;
const repoOf = (url) => ISSUE_URL.exec(url || '')?.[2] ?? null;

/** Keep the target the numbers belong to: asked when the sync is switched off and pointed elsewhere later. */
export function rememberTarget({ owner, repo }) {
  if (owner && repo) { kvSet('gh.last_owner', owner); kvSet('gh.last_repo', repo); }
}

/** What the change `from` → `to` leaves pointing at the old place: {repo, owner, tasks, issues_n, boards_n, from}, or null —
    nothing does. `repo`, `owner` — whether each of them changed. */
export function movedTarget(from, to) {
  if (!to.owner || !to.repo) return null; // switched off
  const was = from.owner && from.repo ? from : { owner: kvGet('gh.last_owner') || '', repo: kvGet('gh.last_repo') || '' };
  const owner = Boolean(was.owner) && !same(was.owner, to.owner);
  const repoMoved = Boolean(was.repo) && !same(was.repo, to.repo);
  const tasks = was.repo && !repoMoved ? []
    : db.prepare('SELECT id, gh_issue_url AS url FROM tasks WHERE gh_issue_number IS NOT NULL').all()
      .filter(({ url }) => { const r = repoOf(url); return r ? !same(r, to.repo) : repoMoved; });
  // the issue of a deleted task still to be closed goes by its number too
  const closing = repoMoved ? db.prepare("SELECT COUNT(*) AS n FROM sync_queue WHERE op = 'delete_issue'").get().n : 0;
  const boards = owner ? db.prepare('SELECT COUNT(*) AS n FROM projects WHERE gh_project_id IS NOT NULL').get().n : 0;
  if (!tasks.length && !closing && !boards) return null;
  const repo = tasks.length > 0 || closing > 0;
  return { repo, owner: boards > 0, tasks, issues_n: tasks.length + closing, boards_n: boards,
    from: { owner: was.owner || null, repo: was.repo || repoOf(tasks[0]?.url) } };
}

/** The place was renamed: the numbers are right, the addresses kept with them are not. */
export function targetRenamed(moved, to) {
  const set = db.prepare('UPDATE tasks SET gh_issue_url = ? WHERE id = ?');
  for (const t of moved.tasks) if (ISSUE_URL.test(t.url || '')) set.run(t.url.replace(ISSUE_URL, (_, host, _repo, rest) => `${host}${to.repo}${rest}`), t.id);
}

/** Another place: the numbers of the old one are forgotten, with everything queued for it. Its issues and boards stay on
    GitHub as they are. */
export function targetOther(moved) {
  const drop = (where, ...args) => {
    for (const { id } of db.prepare(`SELECT id FROM sync_queue WHERE ${where}`).all(...args)) {
      db.prepare('DELETE FROM sync_queue WHERE id = ?').run(id);
      resolveErrors(id);
    }
  };
  if (moved.repo) {
    const forget = db.prepare('UPDATE tasks SET gh_issue_number = NULL, gh_issue_url = NULL, gh_item_id = NULL WHERE id = ?');
    for (const t of moved.tasks) { forget.run(t.id); drop('task_id = ?', t.id); }
    drop("op = 'delete_issue'");
  }
  if (moved.owner) {
    db.prepare('UPDATE projects SET gh_project_number = NULL, gh_project_id = NULL, gh_status_field_id = NULL, gh_status_options = NULL').run();
    db.prepare('UPDATE tasks SET gh_item_id = NULL').run();
    drop("op = 'remove_item'");
  }
}

/** Queue the issues that are not there: of the open tasks — a closed one gets its issue with its next change. `boards` —
    also the cards on the boards of a new owner, for the issues that are kept. Returns how many. */
export function backfillIssues(rows, snapshot, { boards = false } = {}) {
  const need = rows.filter((t) => !['done', 'cancelled'].includes(t.status) && (!t.gh_issue_number || (boards && !t.gh_item_id)));
  for (const t of need) enqueue('create_issue', t.id, snapshot(t));
  return need.length;
}
