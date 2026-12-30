
/** 'heavy' — Claude Code warns about the file; 'long' — longer than the docs ask; 'ok'. */
export function fileState(f, norms) {
  if (!f) return 'none';
  if (f.chars > norms.file_chars) return 'heavy';
  if (f.lines > norms.lines) return 'long';
  return 'ok';
}

export const fixable = (main, norms) => ['heavy', 'long'].includes(fileState(main, norms));

/** The files of a project loaded on demand that Claude Code cuts to their start. Pure. */
export const cutFiles = (p, norms) => (p?.nested || []).filter((f) => f.chars > norms.file_chars);
export function fixKind(p, norms) {
  if (p?.main && fixable(p.main, norms)) return 'shrink';
  if (cutFiles(p, norms).length) return 'split';
  return p?.main ? 'tidy' : null;
}

const FIX_WORK = new Set(['prep', 'doing', 'ready', 'deploy']);
export function fixStage(fix) {
  if (!fix) return 'none';
  if (FIX_WORK.has(fix.status)) return 'work';
  if (fix.status === 'review') return 'review';
  if (fix.status === 'backlog' || fix.status === 'todo') return 'todo';
  return 'none';
}

const RANK = { heavy: 0, long: 1, ok: 2 };

/** The projects split for the section: with their own CLAUDE.md (worst first, then the most loaded at the start), without
    one, without a folder on this computer. */
export function healthGroups(projects, norms) {
  const own = [];
  const bare = [];
  const away = [];
  for (const p of projects) {
    if (!p.files) away.push(p);
    else if (p.main) own.push(p);
    else bare.push(p);
  }
  const rank = (p) => (cutFiles(p, norms).length ? RANK.heavy : RANK[fileState(p.main, norms)]);
  own.sort((a, b) => (rank(a) - rank(b)) || (b.main.chars - a.main.chars));
  bare.sort((a, b) => (cutFiles(b, norms).length - cutFiles(a, norms).length) || (b.chars - a.chars));
  return { own, bare, away };
}

/** All a session of the project reads at its start: its files and the person's own ones; over the norm of the total? */
export function startTotal(p, everywhere, norms) {
  const chars = (p.chars || 0) + (everywhere?.chars || 0);
  return { chars, over: chars > norms.total_chars };
}

export function healthCounts(own, norms, bare = []) {
  const n = { long: 0, heavy: 0, cut: 0 };
  for (const p of own) {
    const s = fileState(p.main, norms);
    if (s === 'heavy') n.heavy++;
    if (s !== 'ok') n.long++;
  }
  for (const p of [...own, ...bare]) n.cut += cutFiles(p, norms).length;
  return n;
}

const BY_SIZE = (a, b) => (b.size || 0) - (a.size || 0) || String(a.path).localeCompare(String(b.path));
/** The stands split for the section — what can go first, the biggest first: {free, unsent, busy, reading}. */
export function standGroups(stands) {
  const out = { free: [], unsent: [], busy: [], reading: [] };
  for (const s of stands || []) (out[s.state] || out.reading).push(s);
  for (const k of Object.keys(out)) out[k].sort(BY_SIZE);
  return out;
}
/** How many stands and how much room: {n, size, freeN, freeSize}. */
export function standTotals(stands) {
  let size = 0; let freeN = 0; let freeSize = 0;
  for (const s of stands || []) {
    size += s.size || 0;
    if (s.state === 'free') { freeN += 1; freeSize += s.size || 0; }
  }
  return { n: (stands || []).length, size, freeN, freeSize };
}
/** A tick only on a stand that can go: a busy one or one with work not in main never gets into a cleanup. */
export const tickable = (s) => s?.state === 'free';
/** «Show what is not in main» — only on a stand with work not in main. */
export const diffable = (s) => s?.state === 'unsent';
/** The chosen folders that can still go: a stand chosen earlier that is no longer free drops out of the choice. */
export const chosenFree = (chosen, stands) => (stands || []).filter((s) => tickable(s) && chosen.has(s.path)).map((s) => s.path);
/** «Tick all that can go» / «Untick all»: every stand that can go, and nothing else; pressed with all of them ticked —
    none. Changes `chosen` in place. */
export function tickAll(chosen, stands) {
  const free = (stands || []).filter(tickable);
  if (free.length && chosenFree(chosen, stands).length === free.length) chosen.clear();
  else for (const s of free) chosen.add(s.path);
  return chosen;
}
/** The weight of a stand or of the free room: under a gigabyte in MB (a stand of a few files is no «0.0 GB»); '—' unknown. */
export function sizeWords(n, { tr, fmtNum }) {
  if (!n) return '—';
  if (n >= 1024 ** 3) return `${fmtNum(n / 1024 ** 3, 1)} ${tr('GB')}`;
  return `${fmtNum(Math.max(1, Math.round(n / 1024 ** 2)), 0)} ${tr('MB')}`;
}
/** Why a stand is not free, in words: each reason of `s.why` (src/stands.js, standState) said, none left as its code. */
export function whyWords(s, { tr, plural, statusWord = (x) => x }) {
  const lost = (s.commits || []).filter((c) => !c.found);
  const n = lost.filter((c) => !c.merge).length;
  const m = lost.filter((c) => c.merge).length;
  const words = {
    session: () => tr('a Claude session is open in the folder'),
    process: () => tr('a process runs in the folder'),
    task: () => `${tr('its task is in work')}${s.task ? ` (${statusWord(s.task.status)})` : ''}`,
    locked: () => tr('the worktree is locked'),
    main: () => `${tr('a branch the repository keeps')}${s.branch ? ` (${s.branch})` : ''}`,
    project: () => tr('a project of the board lives in the folder'),
    unknown: () => tr('could not tell what is in it'),
    dirty: () => `${tr('not committed')}: ${s.changes?.files ?? '?'} ${plural(s.changes?.files ?? 0, 'file', 'files')}`,
    ignored: () => `${tr('ignored data not in the main checkout')}: ${s.ignored?.files ?? '?'} ${plural(s.ignored?.files ?? 0, 'file', 'files')}`,
    commits: () => `${tr('not in main')}: ${n} ${plural(n, 'commit', 'commits')}`,
    merge: () => `${tr('a merge with changes of its own')}: ${m}`,
    detached: () => tr('detached HEAD with commits of its own'),
  };
  return (s.why || []).map((w) => (words[w] ? words[w]() : w)).join(' · ');
}
export function commitWords(c, tr) {
  if (c.found === 'patch') return tr('in main as the same change');
  if (c.found === 'content') return tr('its changes are in main');
  if (c.merge) return tr('a merge with changes of its own');
  if (c.like === 'title') return tr('not in main: its title is, the changes differ');
  if (c.like === 'issue') return tr('not in main: its issue is, the changes differ');
  return tr('not in main');
}

export function walkPct(done, total) {
  const d = Number(done) || 0;
  const t = Number(total) || 0;
  if (t <= 0 || d <= 0) return 0;
  return Math.min(100, Math.round((d / t) * 100));
}
/** The bar itself: `label` — already translated and escaped; numbers only from the server, never its text; `kind` — whose
    walk it is (`data-walk`): the section redrawn on an event keeps its own bar instead of drawing it from zero again. */
export function walkBarHTML(label, done, total, kind = '') {
  const t = Math.max(0, Number(total) || 0);
  const d = Math.min(t, Math.max(0, Number(done) || 0));
  const n = t ? `${d} / ${t}` : '';
  return `<div class="hl-walk"${kind ? ` data-walk="${kind}"` : ''} role="progressbar" aria-valuemin="0" aria-valuemax="${t || 100}" aria-valuenow="${t ? d : 0}">`
    + `<div class="hl-walk-h muted"><span>${label}</span><span class="hl-walk-n">${n}</span></div>`
    + `<div class="hl-walk-track"><span class="hl-walk-fill" style="width:${walkPct(d, t)}%"></span></div></div>`;
}

export const SLOW_ANSWER_SHOWN_MS = 1000;
export function loadWords(v, { tr, fmtNum }) {
  if (!v) return null;
  const sec = (ms) => `${fmtNum(ms / 1000, 1)} ${tr('s')}`;
  const msw = (ms) => `${fmtNum(ms, 0)} ${tr('ms')}`;
  if (!v.last?.loop) return { slow: false, text: tr('The board measures its own speed — the first figures in a minute.'), routes: '' };
  let text = tr('The board kept its work waiting up to {ms} in the last minute').replace('{ms}', msw(v.last.loop.p95));
  if (v.worst?.loop && v.minutes > 1) text += `; ${tr('the worst minute of the hour — {ms}').replace('{ms}', msw(v.worst.loop.p95))}`;
  text += '.';
  if (v.slow) text += ` ${tr('That is slow — the error log has a record of it.')}`;
  else if (v.mac_busy && v.last.machine) {
    text += ` ${tr('The Mac is overloaded (load {load} on {cores} cores) — everything answers slowly, not only the board; the error log keeps no record of it.')
      .replace('{load}', fmtNum(v.last.machine.load[0], 0)).replace('{cores}', fmtNum(v.last.machine.cores, 0))}`;
  }
  const slowest = (v.slowest || []).filter((r) => r.max >= SLOW_ANSWER_SHOWN_MS && !r.waits);
  const routes = slowest.length ? `${tr('Slowest answers this hour:')} ${slowest.map((r) => `${r.route} ${sec(r.max)}`).join(', ')}` : '';
  return { slow: Boolean(v.slow), text, routes };
}

const START_PARTS = [['instructions', 'instructions'], ['skills', 'list of skills'], ['mcp', 'MCP servers'], ['tools', 'built-in tools'],
  ['system', 'system text'], ['kanban', 'kanban skill']];
export const startParts = (parts, { tr }) => START_PARTS.filter(([key]) => Number.isFinite(parts?.[key]) && parts[key] > 0).map(([key, label]) => ({ key, label: tr(label), chars: parts[key] }));

export function reviewWords(r, limits, { tr, fmtNum, plural }) {
  if (!r) return null;
  const bytes = (n) => `${fmtNum(n, 0)} ${plural(n, 'byte', 'bytes')}`;
  const branch = r.branch || 'origin/HEAD';
  const reads = tr('code review reads it from the default branch, not from the working copy');
  const warn = [];
  let tag = '';
  const branches = () => `${r.others.join(', ')}${r.others_n > r.others.length ? ` (+${r.others_n - r.others.length})` : ''}`;
  if (r.state === 'in-default') {
    let state = tr('in {branch}').replace('{branch}', branch);
    if (r.link !== undefined) state += ` · ${tr('a link to {path}').replace('{path}', r.link)}`;
    if (Number.isFinite(r.size)) state += ` · ${bytes(r.size)}`;
    else {
      // the link leads to no file of the branch: there is nothing to read
      warn.push(tr('REVIEW.md is a link to a file that is not in {branch} — code review gets no instructions from it').replace('{branch}', branch));
      return { tag: tr('REVIEW.md: a broken link'), state, detail: reads, warn };
    }
    if (r.includes?.files) state += ` · ${tr('with the files it includes')}: ${r.includes.files} ${plural(r.includes.files, 'file', 'files')}, ${bytes(r.includes.bytes)}`;
    if (r.work && r.work.same === false) {
      warn.push(tr('the working copy differs from {branch} — code review reads the one in {branch}').replaceAll('{branch}', branch));
      tag = tr('REVIEW.md differs from {branch}').replace('{branch}', branch);
    }
    const skipped = r.includes?.skipped || [];
    const named = (why) => [...new Set(skipped.filter((s) => s.why === why).map((s) => s.name))].join(', ');
    for (const [why, words, n] of [
      ['missing', 'no such skill file in {branch} — the line is skipped', null],
      ['link', 'a symbolic link is not included — commit a copy of the file', null],
      ['skill-size', 'a skill file over {n} bytes is skipped', limits?.skill_bytes],
    ]) {
      const names = named(why);
      if (!names) continue;
      warn.push(`${tr(words).replace('{branch}', branch).replace('{n}', fmtNum(n ?? 0, 0))}: ${names}`);
      tag = tr('REVIEW.md: include lines skipped');
    }
    if (limits && named('count')) {
      warn.push(`${tr('more than {n} included files — code review takes at most {n}').replaceAll('{n}', fmtNum(limits.files, 0))}: ${named('count')}`);
      tag = tr('REVIEW.md past its limits');
    }
    if (limits && (named('bytes') || r.size >= limits.bytes)) {
      const words = tr('{n} bytes or more with the files it includes — a file that reaches the limit is skipped whole').replace('{n}', fmtNum(limits.bytes, 0));
      warn.push(named('bytes') ? `${words}: ${named('bytes')}` : words);
      tag = tr('REVIEW.md past its limits');
    }
    return { tag, state, detail: reads, warn };
  }
  if (r.state === 'absent' || r.state === 'no-default' || r.state === 'no-remote') {
    const state = r.state === 'absent' ? tr('not in {branch}').replace('{branch}', branch)
      : r.state === 'no-default' ? tr('no origin/HEAD — the default branch is not known here')
        : tr('the repository has no remote — no default branch');
    const detail = r.state === 'no-default' ? `${reads}; ${tr('git remote set-head origin --auto sets it')}` : reads;
    if (r.state !== 'absent') {
      // no default branch to read from: whatever copy there is, code review may not find it
      if (r.work || r.others_n) {
        warn.push(tr('REVIEW.md is here, but the default branch is not known — code review may not find it'));
        tag = tr('REVIEW.md: no default branch');
      }
      return { tag, state, detail, warn };
    }
    if (r.work) warn.push(tr('REVIEW.md is only in the working copy — code review will not see it'));
    if (r.others_n) warn.push(`${tr('REVIEW.md is only in other branches — code review will not see it')}: ${branches()}`);
    if (r.work && !r.others_n) tag = tr('REVIEW.md only in the working copy');
    else if (r.others_n) tag = tr('REVIEW.md not in the default branch');
    return { tag, state, detail, warn };
  }
  const state = { 'not-repo': tr('the folder is not in a git repository'), 'no-git': tr('git is not found on this computer') }[r.state]
    || tr('could not ask git');
  return { tag: '', state, detail: '', warn }; // outside git there is no default branch to speak of
}

const PERM_WHY = {
  remote: 'reaches another computer',
  network: 'sends and fetches over the network',
  push: 'pushes with your keys — a rule like this matches git push --force too',
  github: 'acts on GitHub with your account: merges, releases, deletes',
  publish: 'publishes a package for everyone',
  delete: 'deletes files or work not committed yet',
  sudo: 'runs as the administrator',
  infra: 'drives containers and clusters',
  database: 'reads and changes a database',
  kill: 'stops processes, the board\'s own too',
  all: 'every command — auto mode drops a rule this broad, the other modes do not',
};
const PERM_WHERE = { user: 'your settings, every project', project: '.claude/settings.json of the project', local: '.claude/settings.local.json of the project' };
export function permWords(f, { tr }) {
  const where = tr(PERM_WHERE[f.level] || f.level);
  if (f.what === 'keys') {
    return { head: f.name, why: tr('keys — no deny rule keeps Claude from reading them'), fix: `${tr('Add to permissions.deny')}: ${f.suggest}`, where };
  }
  if (f.what === 'env') {
    return { head: f.names.join(', '), why: tr('secrets — no deny rule keeps Claude from reading them'), fix: `${tr('Add to permissions.deny')}: ${f.suggest.join(', ')}`, where };
  }
  if (f.what === 'bypass') {
    return { head: f.rule, why: tr('every tool runs unasked, with no check at all'), fix: tr('Remove it, or start such sessions only on purpose'), where };
  }
  // the advice of an allow rule is the same for all of them — the page says it once under the block (`shared`)
  return {
    head: f.rule,
    why: `${tr(PERM_WHY[f.what] || f.what)}; ${tr('runs without asking, and in auto mode without its check')}`,
    fix: tr('Remove such a rule from permissions.allow or narrow it; what you trust in auto mode, say in autoMode.allow — its check still sees each command.'),
    where,
    shared: true,
  };
}

export const sentenceEnd = (s) => (s.endsWith('.') ? s : `${s}.`);

export function unpushedGroups(d) {
  const newest = (a, b) => (b.at || 0) - (a.at || 0) || String(a.branch).localeCompare(String(b.branch));
  const alone = d.repos.filter((r) => r.remote === 'none' || r.remote === 'empty').sort((a, b) => (b.commits || 0) - (a.commits || 0));
  const by = new Map();
  const landed = [];
  const likely = [];
  for (const b of d.branches) {
    if (!b.read) continue;
    if (b.lost === 0) { landed.push(b); continue; }
    if (!b.main && b.lost && b.like === b.lost) { likely.push(b); continue; } // main itself ahead is always said
    const id = b.project ? `p:${b.project.slug}` : `r:${b.top}`;
    if (!by.has(id)) by.set(id, { id, name: b.project?.name || b.repo_name, slug: b.project?.slug || null, branches: [], commits: 0, at: 0, main: false });
    const g = by.get(id);
    g.branches.push(b);
    g.commits += b.lost ?? b.n;
    g.at = Math.max(g.at, b.at || 0);
    g.main ||= b.main;
  }
  const groups = [...by.values()].sort((a, b) => (b.main - a.main) || (b.branches.length - a.branches.length) || a.name.localeCompare(b.name));
  for (const g of groups) g.branches.sort((a, b) => (b.main - a.main) || newest(a, b));
  const behind = new Set(d.branches.map((b) => b.top));
  return { alone, groups, likely: likely.sort(newest), landed: landed.sort(newest), unread: d.repos.filter((r) => r.remote === null),
    clean: d.repos.filter((r) => r.remote === 'ok' && !behind.has(r.top)).length };
}
/** How many commits of a branch are only here: «5 commits»; «3 commits of 5 — the rest is in main»; not compared — said. */
export function unpushedWords(b, { tr, plural }) {
  const n = (k) => `${k} ${plural(k, 'commit', 'commits')}`;
  if (b.lost === null) return `${n(b.n)} · ${tr('not compared with main')}`;
  return b.lost && b.lost < b.n ? `${n(b.lost)} ${tr('of')} ${b.n}, ${tr('the rest is in main')}` : n(b.n);
}
