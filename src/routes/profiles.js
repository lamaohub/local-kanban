import { db } from '../db.js';
import { emit } from '../bus.js';
import { resolveTask } from './tasks.js';
import { PROFILES_MAX, defaultProfileId, dropProfileFiles, knownServers, listProfiles, profileById, profileInput, refreshProfileFiles, setDefaultProfile, shown } from '../profiles.js';
import { isGuest } from '../share.js';
import { openTune, profileTuneTask } from '../profile-tune.js';

export default async function profileRoutes(app) {
  const changed = () => emit('profiles.updated', { profiles: listProfiles(), default: defaultProfileId() });
  // names of the person's MCP servers and plugins, for the editor (not to a guest of Wi-Fi: the owner's setup)
  app.get('/api/profiles', (req) => ({ profiles: listProfiles(), default: defaultProfileId(), ...(isGuest(req) ? {} : knownServers()) }));
  app.put('/api/profiles/default', (req, reply) => {
    const pid = req.body?.profile;
    if (pid !== null && !(Number.isInteger(pid) && profileById(pid))) return reply.code(400).send({ error: 'profile: the id of a profile, or null', field: 'profile' });
    setDefaultProfile(pid);
    changed();
    return { default: defaultProfileId() };
  });
  app.post('/api/profiles', (req, reply) => {
    if (db.prepare('SELECT COUNT(*) AS n FROM launch_profiles').get().n >= PROFILES_MAX) return reply.code(409).send({ error: `at most ${PROFILES_MAX} profiles` });
    const r = profileInput(req.body);
    if (r.error) return reply.code(400).send(r);
    const id = db.prepare('INSERT INTO launch_profiles (name, model, effort, env, mcp, plugins_off) VALUES (@name, @model, @effort, @env, @mcp, @plugins_off)').run(r.row).lastInsertRowid;
    changed();
    return reply.code(201).send(shown(profileById(Number(id))));
  });
  app.patch('/api/profiles/:pid', (req, reply) => {
    const was = profileById(Number(req.params.pid));
    if (!was) return reply.code(404).send({ error: 'profile not found' });
    const r = profileInput(req.body, was);
    if (r.error) return reply.code(400).send(r);
    db.prepare('UPDATE launch_profiles SET name = @name, model = @model, effort = @effort, env = @env, mcp = @mcp, plugins_off = @plugins_off WHERE id = @id').run({ ...r.row, id: was.id });
    refreshProfileFiles(profileById(was.id));
    changed();
    return shown(profileById(was.id));
  });
  app.delete('/api/profiles/:pid', (req, reply) => {
    const id = Number(req.params.pid);
    if (!profileById(id)) return reply.code(404).send({ error: 'profile not found' });
    db.transaction(() => {
      db.prepare('UPDATE projects SET profile_id = NULL WHERE profile_id = ?').run(id);
      db.prepare('DELETE FROM launch_profiles WHERE id = ?').run(id); // a task's own goes with it (ON DELETE CASCADE)
    })();
    dropProfileFiles(id);
    changed();
    return { ok: true };
  });
  app.get('/api/profiles/tune', () => ({ task: openTune() }));
  app.post('/api/profiles/tune', async (req, reply) => {
    const project = req.body?.project;
    if (typeof project !== 'string' || !project) return reply.code(400).send({ error: 'project: the slug of a project with a folder', field: 'project' });
    const r = await profileTuneTask(app, project);
    if (r.code) { const { code, ...body } = r; return reply.code(code).send(body); }
    return r;
  });
  // a task's own profile; null — the project's
  app.put('/api/tasks/:id/profile', (req, reply) => {
    const t = resolveTask(req.params.id);
    if (!t) return reply.code(404).send({ error: 'task not found' });
    const pid = req.body?.profile;
    if (pid !== null && !(Number.isInteger(pid) && profileById(pid))) return reply.code(400).send({ error: 'profile: the id of a profile, or null', field: 'profile' });
    if (pid === null) db.prepare('DELETE FROM task_profiles WHERE task_id = ?').run(t.id);
    else db.prepare('INSERT INTO task_profiles (task_id, profile_id) VALUES (?, ?) ON CONFLICT (task_id) DO UPDATE SET profile_id = excluded.profile_id').run(t.id, pid);
    return { profile: pid };
  });
}
