
import { stat } from 'node:fs/promises';
import { PORT } from './config.js';
import { db, uiLang } from './db.js';

const own = { host: `127.0.0.1:${PORT}` };
export const AUDIT_TITLES = { ru: 'Аудит инструкций Claude Code', en: 'Audit the Claude Code instructions' };

const WORDS = {
  ru: () => `Прогнать аудит инструкций Claude Code этого проекта и сдать отчёт. Файлы не менять: что править — решает человек.\n\n1. Запусти аудит: скилл claude-api с аргументом «prompt-audit» (то же делает /doctor prompt-audit в Claude Code 2.1.352 и новее). Скилла или подкоманды нет — напиши это заметкой (kb note) с версией из «claude --version» и сдай задачу.\n2. Объём — только инструкции, которые грузятся в сессии этого проекта: CLAUDE.md, CLAUDE.local.md и AGENTS.md папки, папок выше и подпапок, их импорты; .claude/rules, .claude/skills, .claude/commands и .claude/agents проекта; те же файлы и каталоги в ~/.claude. Файлы настроек, .mcp.json и ~/.claude.json не читать: там бывают секреты. Правка файла в ~/.claude действует во всех проектах — так её и помечай.\n3. Ничего не применять, даже если аудит предложит: ни правок файлов, ни коммитов.\n4. Отчёт — заметкой в карточку (kb note): сводка, таблица находок (где, цитата, почему устарело, уверенность, что сделать) и предлагаемые правки. Находку, которой на диске уже нет, не пиши. Отдельным разделом — правила, которые Claude придумал себе сам и которые строже, чем требует риск: они грузятся в каждую сессию, и модель осторожничает сверх меры (системная карта Claude Opus 5.6, раздел 6.1.2); чьё правило, видно по git log и git blame.\n5. Затем kb review.\n\nЗадачу завела доска: раздел «Здоровье», кнопка «Аудит».`,
  en: () => `Run the audit of the Claude Code instructions of this project and hand in the report. Change no file: what to edit is the person's decision.\n\n1. Run the audit: the skill claude-api with the argument «prompt-audit» (the same as /doctor prompt-audit in Claude Code 2.1.352 and later). No such skill or subcommand — say so in a note (kb note) with the version from «claude --version» and hand the task in.\n2. The scope — only the instructions a session of this project loads: CLAUDE.md, CLAUDE.local.md and AGENTS.md of the folder, of the folders above and of the subfolders, and their imports; .claude/rules, .claude/skills, .claude/commands and .claude/agents of the project; the same files and folders in ~/.claude. Do not read the settings files, .mcp.json or ~/.claude.json: they may hold secrets. An edit of a file in ~/.claude acts in every project — mark it so.\n3. Apply nothing, even what the audit proposes: no edits of files, no commits.\n4. The report — a note of the card (kb note): a summary, a table of the findings (where, a quote, why it is out of date, how sure, what to do) and the edits proposed. A finding no longer on the disk is not written. In a section of its own — the rules Claude made up for itself that are stricter than the risk calls for: they load into every session, and the model grows overcautious (the system card of Claude Opus 5.6, section 6.1.2); whose a rule is, git log and git blame tell.\n5. Then kb review.\n\nThe board opened this task: the Health section, the button «Audit».`,
};

/** The open audit of each project, the newest: {slug: {id, key, status}}. Read on every look of the section. */
export function openAudits() {
  const rows = db.prepare(`SELECT p.slug, t.id, p.prefix || '-' || t.task_no AS key, t.status FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE p.archived = 0 AND t.title IN (?, ?) AND t.status NOT IN ('done', 'cancelled') ORDER BY t.id`).all(AUDIT_TITLES.ru, AUDIT_TITLES.en);
  const out = {};
  for (const r of rows) out[r.slug] = { id: r.id, key: r.key, status: r.status }; // the newest wins
  return out;
}

const auditing = new Map();
/** The task of «Audit» for a project: the one still open (Backlog → To do), else a new one in To do.
    {key, created} or {code, error, reason, …} of a refusal. */
export function auditTask(app, slug) {
  const key = String(slug || '');
  const run = (auditing.get(key) || Promise.resolve()).then(() => auditOnce(app, key));
  const done = run.catch(() => {});
  auditing.set(key, done);
  done.then(() => { if (auditing.get(key) === done) auditing.delete(key); });
  return run;
}
async function auditOnce(app, slug) {
  const p = db.prepare('SELECT id, slug, path, archived FROM projects WHERE slug = ?').get(slug);
  if (!p) return { code: 404, error: 'project not found' };
  if (p.archived) return { code: 400, error: 'the project is archived' };
  const folder = p.path ? await stat(p.path).then((st) => st.isDirectory(), () => false) : false;
  if (!folder) return { code: 409, reason: 'no-folder', error: 'the project has no folder on this computer — set it in the project' };
  const open = db.prepare(`SELECT p.prefix || '-' || t.task_no AS key, t.status FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.project_id = ? AND t.title IN (?, ?) AND t.status NOT IN ('done', 'cancelled') ORDER BY t.id DESC LIMIT 1`).get(p.id, AUDIT_TITLES.ru, AUDIT_TITLES.en);
  if (open?.status === 'review') return { code: 409, reason: 'review', key: open.key, error: 'the last audit of this project waits for your review' };
  if (open) {
    if (open.status === 'backlog') {
      const res = await app.inject({ method: 'PATCH', url: `/api/tasks/${encodeURIComponent(open.key)}`, headers: own, payload: { status: 'todo' } });
      if (res.statusCode >= 300) return { code: res.statusCode, error: res.json?.().error || 'could not move the task to To do' };
    }
    return { key: open.key, created: false };
  }
  const lang = uiLang() === 'en' ? 'en' : 'ru';
  const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: own,
    payload: { project: p.slug, title: AUDIT_TITLES[lang], description: WORDS[lang](), status: 'todo' } });
  if (res.statusCode >= 300) return { code: res.statusCode, error: res.json().error || 'could not open the task' };
  return { key: res.json().key, created: true };
}
