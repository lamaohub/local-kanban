
/** What a Claude of profile `p` gets: {mcp: null (all the person's) | [names], off: [plugins], artifacts, extra: [model,
    effort, variables other than the switch of publishing]}. null — no profile: everything. */
export function keepsOf(p) {
  if (!p) return null;
  const extra = [];
  if (p.model) extra.push(p.model);
  if (p.effort) extra.push(p.effort);
  for (const n of p.env || []) if (n !== 'CLAUDE_CODE_DISABLE_ARTIFACT') extra.push(n);
  return { mcp: Array.isArray(p.mcp) ? p.mcp : null, off: p.plugins_off || [], artifacts: p.artifacts !== false, extra };
}

/** The projects not archived, each with the profile it starts with: {slug, name, path, own: id|null, profile: p|null,
    from: 'own' | 'board' | 'none'}. A profile_id that names no profile (deleted on another tab) counts as none of its own. */
export function projectProfiles(projects, profiles, boardId) {
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  const board = byId.get(boardId) || null;
  return (projects || []).filter((p) => !p.archived).map((p) => {
    const own = byId.get(p.profile_id) || null;
    return { slug: p.slug, name: p.name, path: p.path || null, own: own ? own.id : null, profile: own || board, from: own ? 'own' : board ? 'board' : 'none' };
  });
}

/** How many projects start with each profile: {id: n}. */
export function profileUse(rows) {
  const n = {};
  for (const r of rows) if (r.profile) n[r.profile.id] = (n[r.profile.id] || 0) + 1;
  return n;
}

/** The project a «Set up with Claude» task goes to: the one picked before (still there, with a folder), else the last opened
    board, else the first project with a folder; null — no project has one (Claude starts in a folder). */
export function tuneProject(rows, picked, last) {
  const ok = (slug) => rows.find((r) => r.slug === slug && r.path);
  return (ok(picked) || ok(last) || rows.find((r) => r.path) || null)?.slug ?? null;
}

/** The open task of the set-up as the section says it: null — none; 'todo' — waits for a start (the button starts it);
    'working' — Claude is on it; 'review' — waits for the person. */
export function tuneStage(task) {
  if (!task) return null;
  if (task.status === 'review') return 'review';
  if (['prep', 'doing', 'ready', 'deploy'].includes(task.status)) return 'working';
  return 'todo';
}
