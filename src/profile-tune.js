import { db, uiLang } from './db.js';
import { PORT } from './config.js';

const own = { host: `127.0.0.1:${PORT}` };
export const TUNE_TITLES = { ru: 'Настроить профили запуска', en: 'Set up the launch profiles' };
export const TUNE_DAYS = 30;

const WORDS = {
  ru: `Настрой профили запуска доски по тому, чем правда пользуются проекты, — и актуализируй, если они уже есть.

Профиль решает, с какими серверами MCP, плагинами и публикацией страниц (Artifact) стартует Claude, которого запускает доска. Описание каждого сервера, инструмента и скилла лежит в каждом запросе сессии: лишнее стоит денег и места в контексте. Сессии, открытые человеком вне доски (Терминал, приложение Claude), профиль не трогает.

1. \`kb profiles\` — профили, профиль доски, профиль каждого проекта, серверы MCP и плагины этого компьютера.
2. Посчитай по перепискам Claude Code за последние ${TUNE_DAYS} дней (~/.claude/projects/*/*.jsonl, и вложенные subagents/*.jsonl), что вызывалось в каждом проекте. Проект сессии — по её полю cwd: папка проекта из \`kb profiles\` или ниже, в том числе копии .claude/worktrees/<…>. Считай блоки tool_use: имя mcp__<сервер>__<инструмент> — сервер MCP; Skill с input.skill вида «<плагин>:<скилл>» — плагин; Artifact, ArtifactComments, ArtifactData и mcp__claude-artifacts__… — публикация страниц. Инструменты приложения Claude (ccd_*, Claude_Browser, computer-use, Claude_Code_iOS_Simulator, visualize, scheduled-tasks) профилем не управляются — их не считай. Скрипт пиши во временную папку, не в проект, переписки только читай.
3. Профиль доски — лёгкий: серверы, которыми пользуется заметная часть проектов; плагины, нужные единицам, выключены; публикация страниц выключена, если ею не пользуются регулярно. Проектам с особыми инструментами (Figma, Blender, свой сервер в папке проекта) — свой профиль, одинаковым — общий; сервер, который вызывался раз-два за месяц, в профиль не тащи. Должен остаться профиль без ограничений для редких случаев (без --mcp: все серверы, все плагины, публикация включена).
4. Меняй только через kb: \`kb profile add\`, \`kb profile edit\`, \`kb profile board\`, \`kb profile project\` (\`kb profile\` без слов — как ими пользоваться). Модель, усердие и окружение профилей, заведённых человеком, не трогай; профиль с ними kb назначить не даст — его назначает человек. Сервер, которого нет в списке «MCP servers» из \`kb profiles\`, в профиль не попадёт.
5. Профили уже есть — это актуализация: меняй только то, что разошлось с использованием, и назови, почему.
6. \`kb note\` с итогом: таблица «проект → профиль → что он оставляет → вызовы за ${TUNE_DAYS} дней» (проекты без вызовов — одной строкой, сколько их), что изменилось. Новый набор действует со следующего запуска; что сессия несёт на старте, покажет «Здоровье → Стартовый набор» по новым сессиям. Затем \`kb review\`.

Задачу завела доска: раздел «Профили», кнопка «Настроить с Claude».`,
  en: `Set up the board's launch profiles by what the projects really use — and bring them up to date if they are there already.

A profile decides which MCP servers, plugins and page publishing (Artifact) the Claude the board starts gets. The description of every server, tool and skill lies in every request of a session: what is not needed costs money and room in the context. Sessions a person opens outside the board (the Terminal, the Claude app) are not touched by a profile.

1. \`kb profiles\` — the profiles, the board's profile, each project's profile, the MCP servers and plugins of this computer.
2. Count from the transcripts of Claude Code of the last ${TUNE_DAYS} days (~/.claude/projects/*/*.jsonl, and the nested subagents/*.jsonl) what each project called. A session's project is by its cwd field: a project folder from \`kb profiles\` or below it, copies in .claude/worktrees/<…> included. Count the tool_use blocks: a name mcp__<server>__<tool> — an MCP server; Skill with input.skill «<plugin>:<skill>» — a plugin; Artifact, ArtifactComments, ArtifactData and mcp__claude-artifacts__… — page publishing. The tools of the Claude app (ccd_*, Claude_Browser, computer-use, Claude_Code_iOS_Simulator, visualize, scheduled-tasks) are not managed by a profile — leave them out. Write the script in a temporary folder, not in a project, and only read the transcripts.
3. The board's profile is lean: the servers a fair share of the projects uses; plugins only a few need are off; page publishing is off unless it is used regularly. Projects with tools of their own (Figma, Blender, a server in the project's folder) get a profile of their own, alike ones a shared one; a server called once or twice a month does not go into a profile. One profile without limits must stay for the rare case (no --mcp: all servers, all plugins, publishing on).
4. Change things only with kb: \`kb profile add\`, \`kb profile edit\`, \`kb profile board\`, \`kb profile project\` (\`kb profile\` alone says how). Do not touch the model, the effort or the environment of profiles the person made; kb will not assign a profile with them — the person does. A server missing from «MCP servers» of \`kb profiles\` will not get into a profile.
5. Profiles are there already — this is an update: change only what parted from the use, and say why.
6. \`kb note\` with the outcome: a table «project → profile → what it keeps → calls in ${TUNE_DAYS} days» (projects without calls — one line with their number), and what changed. The new set works from the next start; what a session carries at the start, «Health → Start set» shows from the new sessions. Then \`kb review\`.

The board opened this task: the Profiles section, the button «Set up with Claude».`,
};

/** The open task «Set up the launch profiles», the newest of any project: {key, status, slug} or null. */
export function openTune() {
  return db.prepare(`SELECT p.prefix || '-' || t.task_no AS key, t.status, p.slug FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE p.archived = 0 AND t.title IN (?, ?) AND t.status NOT IN ('done', 'cancelled') ORDER BY t.id DESC LIMIT 1`).get(TUNE_TITLES.ru, TUNE_TITLES.en) || null;
}

let tuning = Promise.resolve(); // the presses go one by one: the second finds the task the first opened
/** The task of «Set up with Claude» in the project `slug`: the open one (wherever it is; from Backlog → To do), else a new one
    in To do. {key, created} or {code, error, reason, key?} of a refusal. */
export function profileTuneTask(app, slug) {
  const run = tuning.then(() => tuneOnce(app, String(slug || '')));
  tuning = run.catch(() => {});
  return run;
}
async function tuneOnce(app, slug) {
  const open = openTune();
  if (open?.status === 'review') return { code: 409, reason: 'review', key: open.key, error: 'the last set-up of the profiles waits for your review' };
  if (open && ['prep', 'doing', 'ready', 'deploy'].includes(open.status)) return { code: 409, reason: 'working', key: open.key, error: 'Claude is setting up the profiles already' };
  if (open) {
    if (open.status === 'backlog') {
      const res = await app.inject({ method: 'PATCH', url: `/api/tasks/${encodeURIComponent(open.key)}`, headers: own, payload: { status: 'todo' } });
      if (res.statusCode >= 300) return { code: res.statusCode, error: res.json?.().error || 'could not move the task to To do' };
    }
    return { key: open.key, created: false, slug: open.slug };
  }
  const p = db.prepare('SELECT slug, path, archived FROM projects WHERE slug = ?').get(slug);
  if (!p) return { code: 404, error: 'project not found' };
  if (p.archived) return { code: 400, error: 'the project is archived' };
  if (!p.path) return { code: 409, reason: 'no-folder', error: 'the project has no folder — Claude starts in a folder; pick a project with one' };
  const lang = uiLang() === 'en' ? 'en' : 'ru';
  const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: own,
    payload: { project: p.slug, title: TUNE_TITLES[lang], description: WORDS[lang], status: 'todo' } });
  if (res.statusCode >= 300) return { code: res.statusCode, error: res.json().error || 'could not open the task' };
  return { key: res.json().key, created: true, slug: p.slug };
}
