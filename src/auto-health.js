import { realpath } from 'node:fs/promises';
import { relative, isAbsolute, sep } from 'node:path';
import { PORT } from './config.js';
import { db, kvGet, kvSet, logError, uiLang } from './db.js';
import { NORMS, healthView } from './health.js';
import { readRegistry, stateOf, leftOver } from './claude-live.js';
import { noclaudeFilter } from './task-shape.js';
import { cutFiles, fixKind } from '../public/js/health-rules.js';

export const HEALTH_SWITCH = 'automations.health';
const LAST_KEY = 'automations.health.last';
export const HEALTH_EVERY_MS = 24 * 3600_000;
const own = { host: `127.0.0.1:${PORT}` };
const TITLES = { ru: 'Ужать CLAUDE.md', en: 'Shrink CLAUDE.md', split: { ru: 'Разрезать большие файлы инструкций', en: 'Split the large instruction files' },
  tidy: { ru: 'Навести порядок в CLAUDE.md', en: 'Tidy up CLAUDE.md' } };
export const HEALTH_DOCS = 'https://code.claude.com/docs/en/memory';
const fmt = (n) => n.toLocaleString('ru-RU');
const WORDS = {
  ru: (file, chars, lines, by = 'автоматизация') => `${file}: ${fmt(chars)} ${WORDS.ruN(chars, ['знак', 'знака', 'знаков'])} и ${fmt(lines)} ${WORDS.ruN(lines, ['строка', 'строки', 'строк'])} при норме ${fmt(NORMS.file_chars)} знаков и ${fmt(NORMS.lines)} строк. Claude Code предупреждает о большом файле на старте и хуже следует длинным инструкциям.\n\nОптимизировать по документации Claude Code: ${HEALTH_DOCS}\n- в файле оставить общее для любой работы в проекте;\n- подробности по темам — в правила .claude/rules/<тема>.md с paths: (грузятся, только когда Claude работает с этими файлами) или в CLAUDE.md подпапки;\n- @-импорты место не экономят: файл грузится вместе с CLAUDE.md;\n- устаревшее переписать, историю починок не копить — она в git log.\n\nЗадачу завела доска: раздел «Здоровье», ${by}.`,
  en: (file, chars, lines, by = 'an automation') => `${file}: ${fmt(chars)} characters and ${fmt(lines)} lines, the norm is ${fmt(NORMS.file_chars)} characters and ${fmt(NORMS.lines)} lines. Claude Code warns about a large file at the start and follows long instructions worse.\n\nOptimize it by the docs of Claude Code: ${HEALTH_DOCS}\n- keep in the file what any work in the project needs;\n- the details of a topic go to rules .claude/rules/<topic>.md with paths: (they load only when Claude works with those files) or to the CLAUDE.md of a subfolder;\n- @-imports save no room: the file loads together with the CLAUDE.md;\n- rewrite what is out of date, keep no history of fixes — it is in git log.\n\nThe board opened this task: the Health section, ${by}.`,
  button: { ru: 'кнопка «Починить»', en: 'the button «Fix»' }, // who opened it, for the words above
  split: {
    ru: (files, by = 'автоматизация') => `Эти файлы Claude Code грузит по требованию — когда работает с их файлами (правило с paths:) или в их папке (CLAUDE.md подпапки) — и сверх ${fmt(NORMS.file_chars)} знаков отдаёт только начало файла (на окне 1M — до 150 000):\n${files.map((f) => `- ${f.path}: ${fmt(f.chars)} ${WORDS.ruN(f.chars, ['знак', 'знака', 'знаков'])}`).join('\n')}\n\nРазрезать каждый по смыслу (документация Claude Code: ${HEALTH_DOCS}):\n- правило — на несколько правил .claude/rules/<тема>.md, у каждого свои paths: (только файлы его темы);\n- CLAUDE.md подпапки — в правила с paths: или в CLAUDE.md подпапок глубже;\n- ни одна строка не теряется: сверь, что каждая строка старого файла есть в новых;\n- где CLAUDE.md проекта называет файл по имени (указатель, карта модулей) — поправь ссылку.\n\nЗадачу завела доска: раздел «Здоровье», ${by}.`,
    en: (files, by = 'an automation') => `Claude Code loads these files on demand — when it works with their files (a rule with paths:) or in their folder (the CLAUDE.md of a subfolder) — and past ${fmt(NORMS.file_chars)} characters gives only the start of the file (on a window of 1M, up to 150,000):\n${files.map((f) => `- ${f.path}: ${fmt(f.chars)} characters`).join('\n')}\n\nSplit each by its meaning (the docs of Claude Code: ${HEALTH_DOCS}):\n- a rule into several rules .claude/rules/<topic>.md, each with paths: of its own (the files of its topic only);\n- the CLAUDE.md of a subfolder into rules with paths: or into the CLAUDE.md of deeper subfolders;\n- no line is lost: check that every line of the old file is in the new ones;\n- where the CLAUDE.md of the project names the file (an index, a map of modules), fix the name.\n\nThe board opened this task: the Health section, ${by}.`,
  },
  tidy: {
    ru: (file, chars, lines, by) => `${file}: ${fmt(chars)} ${WORDS.ruN(chars, ['знак', 'знака', 'знаков'])} и ${fmt(lines)} ${WORDS.ruN(lines, ['строка', 'строки', 'строк'])} — в норме (до ${fmt(NORMS.file_chars)} знаков и ${fmt(NORMS.lines)} строк). Ужимать ради размера не нужно: проверить, что написанное верно и помогает, и поправить, что нет.\n\nПо документации Claude Code: ${HEALTH_DOCS}\n- устаревшее (пути, команды и файлы, которых больше нет) — сверить с проектом и переписать или убрать;\n- противоречия и повторы — в самом файле, с правилами .claude/rules и с CLAUDE.md подпапок — оставить одно верное место;\n- расплывчатое — сделать проверяемым: команда, путь, число;\n- нужное только для части файлов — в правила .claude/rules/<тема>.md с paths:;\n- правила, которые Claude придумал себе сам и которые строже, чем требует риск (лишние запреты, подтверждения, проверки на всякий случай), — убрать: они грузятся в каждую сессию, и модель осторожничает сверх меры (системная карта Claude Opus 5.6, раздел 6.1.2). Чьё правило — смотреть git log и git blame. Записанное со слов человека и всё о данных, секретах, проде и деньгах не трогать; не ясно, чьё правило, — оставить и назвать в заметке.\n\nПравить нечего — ничего не менять и так и сказать. Убранные правила перечислить дословно заметкой карточки (kb note).\n\nЗадачу завела доска: раздел «Здоровье», ${by}.`,
    en: (file, chars, lines, by) => `${file}: ${fmt(chars)} characters and ${fmt(lines)} lines — within the norm (up to ${fmt(NORMS.file_chars)} characters and ${fmt(NORMS.lines)} lines). It need not be shrunk for its size: check that what it says is true and helps, and correct what does not.\n\nBy the docs of Claude Code: ${HEALTH_DOCS}\n- what is out of date (paths, commands and files that are gone) — check against the project, rewrite or remove;\n- contradictions and repeats — in the file itself, with the rules of .claude/rules and with the CLAUDE.md of subfolders — keep one right place;\n- what is vague — make it checkable: a command, a path, a number;\n- what only some files need — to rules .claude/rules/<topic>.md with paths:;\n- rules Claude made up for itself that are stricter than the risk calls for (needless bans, confirmations, checks just in case) — remove: they load into every session, and the model grows overcautious (the system card of Claude Opus 5.6, section 6.1.2). Whose a rule is — see git log and git blame. Leave alone what was written on the person's word and everything about data, secrets, production and money; not clear whose a rule is — keep it and name it in the note.\n\nNothing to correct — change nothing and say so. List the rules you removed, word for word, in a note of the card (kb note).\n\nThe board opened this task: the Health section, ${by}.`,
  },
  ruN: (n, [one, few, many]) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; },
};

export const ruCount = WORDS.ruN; // for the test of the forms

/** The projects whose own CLAUDE.md is past the norm. Pure. */
export const heavyProjects = (view) => (view.projects || []).filter((p) => p.main && p.main.chars > view.norms.file_chars);
export const cutProjects = (view) => (view.projects || []).filter((p) => cutFiles(p, view.norms).length);

/** Forget the last walk: switched on, the board looks at once. */
export const healthSoon = () => kvSet(LAST_KEY, '0');

export async function tickHealth(app, now) {
  if (kvGet(HEALTH_SWITCH) !== '1' || now - Number(kvGet(LAST_KEY) || 0) < HEALTH_EVERY_MS) return;
  kvSet(LAST_KEY, String(now));
  const projects = db.prepare('SELECT id, slug, name, path, category FROM projects WHERE archived = 0 ORDER BY position, name COLLATE NOCASE').all();
  const view = await healthView(projects);
  const lang = uiLang() === 'en' ? 'en' : 'ru';
  const seen = db.prepare(`SELECT 1 FROM tasks WHERE project_id = ? AND title IN (?, ?) AND status != 'done' LIMIT 1`);
  const open = async (p, titles, description) => {
    const id = projects.find((x) => x.slug === p.slug)?.id;
    if (!id || seen.get(id, titles.ru, titles.en)) return;
    const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: own,
      payload: { project: p.slug, title: titles[lang], description, status: 'backlog' } });
    if (res.statusCode >= 300) logError('server', 'automations', `health task of ${p.slug}: ${res.statusCode} ${res.body.slice(0, 200)}`);
  };
  for (const p of heavyProjects(view)) await open(p, TITLES, WORDS[lang](p.main.path, p.main.chars, p.main.lines));
  for (const p of cutProjects(view)) await open(p, TITLES.split, WORDS.split[lang](cutFiles(p, view.norms)));
}

const WORK = ['prep', 'doing', 'ready', 'deploy'];
const within = (folder, cwd) => {
  const rel = relative(folder, cwd);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};
/** The sessions at work in `folder` among the registry's entries ({cwd, alive, status, since}): their count. Pure. */
export function claudesAt(folder, entries, at = Date.now()) {
  let n = 0;
  for (const e of entries) {
    if (!e.cwd || !within(folder, e.cwd)) continue;
    const st = stateOf(e);
    if (st === 'gone' || st === 'idle') continue;
    if (st === 'background' && leftOver(e, at)) continue; // the bound of «Claude now» itself
    n += 1;
  }
  return n;
}
const real = async (p) => { try { return await realpath(p); } catch { return p; } };

/** What holds a fix of the project's CLAUDE.md now: {sessions, keys} — nothing held when both are empty. */
export async function fixHolds(project, registry = readRegistry) {
  const folder = await real(project.path);
  const entries = await Promise.all([...(await registry()).values()].map(async (e) => ({ ...e, cwd: e.cwd ? await real(e.cwd) : null })));
  const keys = db.prepare(`SELECT p.prefix || '-' || t.task_no AS key FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.project_id = ? AND t.status IN (${WORK.map(() => '?').join(', ')}) AND ${noclaudeFilter('t.')} ORDER BY t.task_no`)
    .all(project.id, ...WORK).map((r) => r.key);
  return { sessions: claudesAt(folder, entries), keys };
}

const ALL_TITLES = [TITLES, TITLES.split, TITLES.tidy].flatMap((t) => [t.ru, t.en]);
const inTitles = `(${ALL_TITLES.map(() => '?').join(', ')})`;
const kindOfTitle = (title) => ['split', 'tidy'].find((k) => title === TITLES[k].ru || title === TITLES[k].en) || 'shrink';
export function openFixes() {
  const rows = db.prepare(`SELECT p.slug, t.id, p.prefix || '-' || t.task_no AS key, t.status FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE p.archived = 0 AND t.title IN ${inTitles} AND t.status NOT IN ('done', 'cancelled') ORDER BY t.id`).all(...ALL_TITLES);
  const out = {};
  for (const r of rows) out[r.slug] = { id: r.id, key: r.key, status: r.status }; // the newest wins
  return out;
}

const fixing = new Map(); // slug → the press in flight
/** The task of «Fix» for a project: one still open of the same title — for a file within the norms any open fix — (backlog → To do), else a new one in To do.
    {key, created} or {code, error, reason, …} of a refusal. */
export function healthFixTask(app, slug, registry) {
  const key = String(slug || '');
  const run = (fixing.get(key) || Promise.resolve()).then(() => fixOnce(app, key, registry));
  const done = run.catch(() => {});
  fixing.set(key, done);
  done.then(() => { if (fixing.get(key) === done) fixing.delete(key); });
  return run;
}
async function fixOnce(app, slug, registry) {
  const p = db.prepare('SELECT id, slug, name, path, category, archived FROM projects WHERE slug = ?').get(slug);
  if (!p) return { code: 404, error: 'project not found' };
  if (p.archived) return { code: 400, error: 'the project is archived' };
  const view = await healthView([p]);
  const h = view.projects[0];
  if (!p.path || h.folder === null || h.missing) return { code: 409, reason: 'no-folder', error: 'the project has no folder on this computer — set it in the project' };
  const kind = fixKind(h, view.norms);
  if (!kind) return { code: 409, reason: 'no-claude-md', error: 'the project has no CLAUDE.md of its own' };
  const titles = TITLES[kind] || TITLES;
  const held = await fixHolds(p, registry);
  if (held.sessions || held.keys.length) return { code: 409, reason: 'busy', error: 'Claude works in the folder of this project — fix it once the work there is over', ...held };
  // the row shows the newest open fix: over a file within the norms the button starts that one, whatever it was opened for
  const names = kind === 'tidy' ? ALL_TITLES : [titles.ru, titles.en];
  const open = db.prepare(`SELECT p.prefix || '-' || t.task_no AS key, t.status, t.title FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.project_id = ? AND t.title IN (${names.map(() => '?').join(', ')}) AND t.status NOT IN ('done', 'cancelled') ORDER BY t.id DESC LIMIT 1`).get(p.id, ...names);
  if (open?.status === 'review') {
    const was = kindOfTitle(open.title);
    return { code: 409, reason: 'review', kind: was, key: open.key, error: was === 'split' ? 'the last split of the instruction files waits for your review' : 'the last fix of this CLAUDE.md waits for your review' };
  }
  if (open) {
    if (open.status === 'backlog') {
      const res = await app.inject({ method: 'PATCH', url: `/api/tasks/${encodeURIComponent(open.key)}`, headers: own, payload: { status: 'todo' } });
      if (res.statusCode >= 300) return { code: res.statusCode, error: res.json?.().error || 'could not move the task to To do' };
    }
    return { key: open.key, created: false };
  }
  const lang = uiLang() === 'en' ? 'en' : 'ru';
  const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: own,
    payload: { project: p.slug, title: titles[lang], description: kind === 'split' ? WORDS.split[lang](cutFiles(h, view.norms), WORDS.button[lang]) : (WORDS[kind] || WORDS)[lang](h.main.path, h.main.chars, h.main.lines, WORDS.button[lang]), status: 'todo' } });
  if (res.statusCode >= 300) return { code: res.statusCode, error: res.json().error || 'could not open the task' };
  return { key: res.json().key, created: true };
}
