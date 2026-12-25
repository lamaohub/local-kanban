import { db, kvGet, kvSet, syncConfigured, logError, resolveErrors, enqueue, opAnswering, SYNC_MAX_ATTEMPTS } from '../db.js';
import { emit } from '../bus.js';
import { taskEvent } from '../task-shape.js';
import * as github from './github.js';

export function syncPaused() {
  return kvGet('sync.paused') === '1';
}

export const ghState = { available: null, lastCheck: 0 };

let draining = false;
let held = 0;
export async function betweenOps(fn) {
  held++;
  try {
    while (draining) await new Promise((r) => { setTimeout(r, 50); });
    return await fn();
  } finally { held--; }
}

async function checkGh() {
  const ttl = ghState.available ? 600000 : 60000;
  if (Date.now() - ghState.lastCheck < ttl) return ghState.available;
  ghState.available = await github.ghAvailable();
  ghState.lastCheck = Date.now();
  return ghState.available;
}

function backoff(attempts) {
  return Math.min(30 * 2 ** attempts, 3600);
}

export async function processOp(row, api = github) {
  const payload = JSON.parse(row.payload);
  const task = row.task_id
    ? db.prepare('SELECT t.*, p.slug AS project FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?').get(row.task_id)
    : null;
  const slug = task?.project || payload.project;
  let project = db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug);
  // delete_issue needs no project: the demo is deleted together with its own, and its issues stayed open
  if (!project && row.op !== 'delete_issue') return;

  const data = { ...payload, ...(task ? {
    title: task.title, description: task.description, status: task.status,
    priority: task.priority, blocked: task.blocked, labels: JSON.parse(task.labels || '[]'),
    gh_issue_number: task.gh_issue_number, gh_item_id: task.gh_item_id,
  } : {}) };
  if (payload.comment_author) { data.comment_author = payload.comment_author; data.comment_body = payload.comment_body; }
  if (payload.key) data.key = payload.key;

  if (row.op !== 'delete_issue' && !data.gh_issue_number && row.op !== 'create_issue') {
    if (task && !db.prepare("SELECT 1 FROM sync_queue WHERE task_id = ? AND op = 'create_issue'").get(row.task_id)) {
      enqueue('create_issue', row.task_id, { ...data, task_id: row.task_id });
    }
    throw new Error('the issue does not exist yet — waiting for create_issue');
  }

  if (task && data.gh_issue_number && !data.gh_item_id && ['set_status', 'close_issue', 'reopen_issue'].includes(row.op)
    && !db.prepare("SELECT 1 FROM sync_queue WHERE task_id = ? AND op = 'create_issue'").get(row.task_id)) {
    enqueue('create_issue', row.task_id, { ...data, task_id: row.task_id });
  }

  switch (row.op) {
    case 'create_issue': {
      if (!task) return;
      project = await api.ensureProject(project);
      let { gh_issue_number: number, gh_issue_url: url, gh_item_id: itemId } = task;
      if (!number) {
        if (row.started_at) {
          const found = await api.findIssueByKey(data.key);
          if (found) ({ number, url } = found);
        }
        if (!number) {
          db.prepare("UPDATE sync_queue SET started_at = datetime('now') WHERE id = ?").run(row.id);
          ({ number, url } = await api.createIssueOnly(project, data));
        }
        if (db.prepare('UPDATE tasks SET gh_issue_number=?, gh_issue_url=? WHERE id=?').run(number, url, task.id).changes === 0) {
          await api.deleteIssue({ gh_issue_number: number }); return;
        }
      }
      if (!itemId) {
        itemId = await api.addToProject(project, url);
        if (db.prepare('UPDATE tasks SET gh_item_id=? WHERE id=?').run(itemId, task.id).changes === 0) {
          await api.deleteIssue({ gh_issue_number: number }); return;
        }
      }
      await api.setItemStatus(project, itemId, data.status || 'backlog');
      emit('task.updated', taskEvent(task.id));
      break;
    }
    case 'set_status': project = await api.ensureProject(project); await api.setItemStatus(project, data.gh_item_id, data.status); break;
    case 'set_priority': await api.setPriority(data); break;
    case 'set_blocked': await api.setBlocked(data); break;
    case 'set_labels': await api.setLabels(data); break;
    case 'add_comment': await api.addComment(data); break;
    case 'update_issue': await api.updateIssue(data, project); break;
    case 'close_issue': project = await api.ensureProject(project); await api.closeIssue(data, project); break;
    case 'reopen_issue': project = await api.ensureProject(project); await api.reopenIssue(data, project); break;
    case 'delete_issue': await api.deleteIssue(payload); break;
    case 'remove_item': await api.removeFromProject(payload); break;
    default: break;
  }
}

export async function drain({ handler = processOp } = {}) {
  if (draining || held) return;
  if (!syncConfigured()) return;
  if (syncPaused()) return;
  draining = true;
  try {
    /* The ops of one task go to GitHub in the order they were made: an op does not run while an
       earlier op of the same task waits for its retry. Otherwise a close that failed once came back a
       minute later, after the reopen made in between, and left the issue of a task in work closed;
       two comments could reach the issue the other way round. Ops of other tasks never wait.
       create_issue waits for nobody: a dependent op made before it (sync switched on later) waits
       for it, and the two would hold each other until the attempts ran out. */
    const rows = db.prepare(`
      SELECT * FROM sync_queue q
      WHERE q.attempts < ${SYNC_MAX_ATTEMPTS} AND q.next_attempt_at <= datetime('now')
        AND (q.task_id IS NULL OR q.op = 'create_issue' OR NOT EXISTS (
          SELECT 1 FROM sync_queue e
          WHERE e.task_id = q.task_id AND e.id < q.id
            AND e.attempts < ${SYNC_MAX_ATTEMPTS} AND e.next_attempt_at > datetime('now')))
      ORDER BY q.id LIMIT 20
    `).all();
    if (!rows.length) return;
    if (!(await checkGh())) return;

    // The same rule within one pass: a task whose op failed in this pass waits; other tasks and
    // projects go on, a single broken task never stalls the whole queue.
    const halted = new Set();
    for (const row of rows) {
      if (held) break;
      if (row.task_id && row.op !== 'create_issue' && halted.has(row.task_id)) continue;
      try {
        await handler(row);
        db.prepare('DELETE FROM sync_queue WHERE id = ?').run(row.id);
        resolveErrors(row.id);
        kvSet('sync.last_ok', new Date().toISOString().slice(0, 19).replace('T', ' '));
      } catch (err) {
        const attempts = row.attempts + 1;
        const delay = err.permanent ? null : backoff(attempts);
        db.prepare(`UPDATE sync_queue SET attempts = ?, last_error = ?, next_attempt_at = datetime('now', ?) WHERE id = ?`)
          .run(err.permanent ? SYNC_MAX_ATTEMPTS : attempts, String(err.message).slice(0, 500), `+${delay ?? 0} seconds`, row.id);
        emit('sync.status', { error: String(err.message).slice(0, 200), op: row.op });
        // replaced while gh ran, the failure goes to the op that replaced it — its success answers it
        logError('sync', row.op, err.message, `attempt ${attempts}, op #${row.id}${row.task_id ? `, task #${row.task_id}` : ''}`, opAnswering(row));
        // later ops of this task wait for this one — and only of this task
        if (row.task_id) halted.add(row.task_id);
      }
    }
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM sync_queue WHERE attempts < ${SYNC_MAX_ATTEMPTS}`).get().n;
    emit('sync.status', { pending });
  } finally {
    draining = false;
  }
}

export function kick() {
  setImmediate(() => drain().catch((e) => logError('sync', 'kick', e?.message || String(e), e?.stack)));
}

export function startWorker() {
  setInterval(() => drain().catch((e) => logError('sync', 'drain', e?.message || String(e), e?.stack)), 5000);
}
