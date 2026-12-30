import { db, uiLang } from '../db.js';
import { PORT } from '../config.js';
import { scalarQuery } from '../query-params.js';
import { cleanupTasks, knownStand, standDiff, standsView } from '../stands.js';
import { unpushedView } from '../unpushed.js';
import { healthView } from '../health.js';
import { healthFixTask, openFixes } from '../auto-health.js';
import { auditTask, openAudits } from '../health-audit.js';
import { permissionsView } from '../permission-check.js';
import { slowWatch } from '../slow-watch.js';
import { startView } from '../start-set.js';
import { profileFor, profileVar } from '../profiles.js';

let flight = null; // a second request while the folders are walked waits for the same walk
let step = { done: 0, total: 0 };
export default async function healthRoutes(app) {
  app.get('/api/health', () => {
    if (!flight) {
      const projects = db.prepare('SELECT slug, name, path, category, profile_id FROM projects WHERE archived = 0 ORDER BY position, name COLLATE NOCASE').all();
      for (const p of projects) {
        const off = profileVar(profileFor([], p), 'CLAUDE_CODE_DISABLE_AUTO_MEMORY');
        if (off !== undefined) p.flag = { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: off } };
      }
      step = { done: 0, total: projects.length };
      flight = healthView(projects, (done, total) => { step = { done, total }; }).finally(() => { flight = null; });
    }
    return flight;
  });
  app.get('/api/health/load', () => slowWatch.view());
  app.get('/api/health/permissions', () => {
    const projects = db.prepare('SELECT slug, name, path FROM projects WHERE archived = 0 ORDER BY position, name COLLATE NOCASE').all();
    return permissionsView(projects);
  });
  app.get('/api/health/progress', () => ({ running: Boolean(flight), done: step.done, total: step.total }));
  app.get('/api/health/stands', (req, reply) => {
    const q = scalarQuery(req.query, ['refresh']);
    if (q.error) return reply.code(400).send({ error: q.error });
    return standsView({ force: q.values.refresh === '1' });
  });
  // what of a stand is not in main — only a folder of the last walk, never a path the request makes up
  app.get('/api/health/stands/diff', async (req, reply) => {
    const q = scalarQuery(req.query, ['path']);
    if (q.error) return reply.code(400).send({ error: q.error });
    if (!q.values.path || !knownStand(q.values.path)) return reply.code(404).send({ error: 'no such stand in the last look', field: 'path' });
    return standDiff(q.values.path, uiLang()); // the headings in the language of the board
  });
  // the task of the cleanup — one per repository; the page then starts each as «Fix» does
  app.post('/api/health/stands/task', async (req, reply) => {
    const paths = req.body?.paths;
    if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string')) return reply.code(400).send({ error: 'paths: a list of folders', field: 'paths' });
    const r = await cleanupTasks(app, paths, uiLang() === 'en' ? 'en' : 'ru', { host: `127.0.0.1:${PORT}` });
    if (r.code) { const { code, ...body } = r; return reply.code(code).send(body); }
    return r;
  });
  app.get('/api/health/unpushed', (req, reply) => {
    const q = scalarQuery(req.query, ['refresh']);
    if (q.error) return reply.code(400).send({ error: q.error });
    return unpushedView({ force: q.values.refresh === '1' });
  });
  let starting = null;
  app.get('/api/health/start', () => {
    starting ||= startView().finally(() => { starting = null; });
    return starting;
  });
  app.get('/api/health/fixes', () => ({ fixes: openFixes(), audits: openAudits() }));
  app.post('/api/health/audit', async (req, reply) => {
    const slug = req.body?.project;
    if (typeof slug !== 'string' || !slug) return reply.code(400).send({ error: 'project: a slug', field: 'project' });
    const r = await auditTask(app, slug);
    if (r.code) { const { code, ...body } = r; return reply.code(code).send(body); }
    return r;
  });
  app.post('/api/health/fix', async (req, reply) => {
    const slug = req.body?.project;
    if (typeof slug !== 'string' || !slug) return reply.code(400).send({ error: 'project: a slug', field: 'project' });
    const r = await healthFixTask(app, slug);
    if (r.code) { const { code, ...body } = r; return reply.code(code).send(body); }
    return r;
  });
}
