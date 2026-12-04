# The working loop: full text

The full text of the core's "Working loop" section: the reasons, exceptions and fine points of each step.
Open it when a step in the core does not answer your case.

Claude takes a task as far as *review* and stops. Only the user moves anything to done/cancelled —
except when the user hands acceptance over with a check task (see Special cases).

**When the prompt lists specific keys** (the 📋 button on the "To do" column produces them) those
are SPECIFIC tasks, not a queue. **Read ALL of them before starting the first** — `kb show <key> <key> …`
with every key, in one go (NOT `kb take`, which pulls ONE next task from the project's `todo`): tasks of one
batch often answer each other — a key, a decision or a file another task needs, two tasks on one place —
and reading them one at a time means doing the first without what the third one says. Then plan the order,
take together what is solved together (see Special cases), and **move each to prep right away:
`kb mv <key> prep`** — `kb show` does not change the status. A task the board started you on with ▶ inside the board or in a
terminal is in prep already: the move only confirms it is yours (a start in the Claude app leaves it where it was). If that answers `<key> is already taken: it is in prep`, another
Claude session holds the task: leave it — do not work on it or move it some other way — say so in chat
and go on with the next key. A key whose task is labelled `noclaude` is the human's own work: leave it too
and say so, unless the human asked for that very task in chat. If `kb show` printed `> 👤 [date] Send back: …`, the task was
returned — the date tells a fresh send-back from an old one you already answered: open the `📎` screenshots with Read and act on that note FIRST. Then follow steps 2–6
for each. Use `kb take X` only when asked to "work through project X" without specific keys.

1. `kb take X` — take a task (lands in prep; description and issue are already in the output).
   "empty" → report it and stop. "empty (N blocked)" is NOT an empty column: every card in To do
   is blocked — list them (`kb ls X -s todo`) and report that, not "nothing to do". "empty (N by hand: KEY …)"
   (possibly after "M blocked, ") means every card left in To do is the human's own work (label `noclaude`):
   say "no tasks for Claude; To do holds N done by hand: KEY, …" and stop — do not offer to remove the label. `> 👤 …` lines are what the human wrote since your last report
   (a send-back and its follow-ups) — act on all of them first.
   `📎 <path>` — open the screenshot with Read.
2. **HARD RULE — starting a task (never skip, even for a one-line change).** `kb info X` → go to
   `path`; its `description:` and `docs:` lines say what the owner wants you to know and which
   documents the project has. Before any code you MUST read the project's `CLAUDE.md` if it has one — **and if
   it does not, find where the project keeps its architecture or research document (`README.md`,
   `EXPERIMENTS.md`, `docs/`) and read that; apply the "doc in the same commit" rule to it**. **Do NOT read
   the deploy skill at the start**: it would sit in the conversation for the whole task, and the session may
   never ship at all — its time is step 4. **Earlier only when the task is about production** (a bug or an
   incident on the server, its logs, a command over ssh, a server config or secret, or a change that takes a
   file the server writes out of git): then load the skill at `deploy_skill_path` before the code and open
   the procedure in its `references/` that fits, rather than inventing a git flow of your own. The matching commit
   rule: **if you change code whose behaviour is documented in the project's `CLAUDE.md`, update
   that section in the SAME commit.** When you edit a document with a script, gate the commit on
   the script succeeding in one chain (`python … && git add … && git commit …`): a script that
   failed on a missing anchor will not stop the next shell command, and the commit would go out
   without the document. Started writing code → `kb mv X doing` (the timer starts).
3. Reference the task's issue in commit messages: `git commit -m "... (#<N>)"` (or `owner/repo#<N>`
   when you commit outside the issues repo) — N comes from the `take`/`show` output. The board
   attaches commit stats to the task on the move to `review`: it looks for a commit that really
   references the issue (`git log -1 --grep=#N`). **When sync is off** (the task has no issue
   number) stats come from the last commit made while the task was in progress, so move the task
   to `doing` BEFORE its commits. The "on main" mark of a card is stricter: it goes by the first key
   of the subject (`TIC-3 fix`, `fix (TIC-3)`; a key further on or in the body is a mention), by
   `owner/repo#<N>`, or by a branch `claude/<key>`, so without an issue name the key first. Commit with `git -C <path>` or after `cd <path>` — the shell's
   cwd may be outside the repository. A project not under git simply skips the commit step; that
   is normal. **Several tasks touching one file** → either one commit referencing both issues
   (`… (#A, #B)`), or the "revert the hunk → commit → restore it" trick; with 3+ interleaved
   changes, slice the full diff into per-issue patch files and apply them with `git apply`,
   committing in between.
4. If `kb info` says "ships on the word": after the commit `kb mv <key> ready` and stop there — the deployment waits for the
   human's word; the board refuses `deploy` from anywhere but `ready`, and `doing` → `review`, also by way of `prep`, and
   will not take `noclaude` or `check` on a task in `prep`, `doing` or `ready`. Do not read the deploy skill before
   that word. Once they say so, go on as below. Nothing to ship after all: `kb review` from `ready`.
   If the project has a `deploy_skill`: `kb mv <key> deploy` → read the skill from `deploy_skill_path` in `kb info`
   (if it is not in the available list, read its SKILL.md at that path) — whole, and BEFORE the first command of the
   deployment, and the procedure in its `references/` your situation matches — then run the deployment with it →
   step 5. Without a deploy_skill, go straight to step 5.
   The generic `deploy` skill ships with the board (`skills/deploy/`) and works purely off
   `kb info` data. Production commands (ssh/rsync) will ask for confirmation — that is expected.
5. `kb review <key> "<two plain sentences: 1) what the problem was 2) how you solved it>"` → take
   the next one. **If the task has a checklist, tick each item as you finish it (`kb check <key>
   <n>`).** Before review every item is either ticked or named in the note as not done — the human
   accepts the task by those boxes, and an unticked done item reads as undone.
6. Stuck, or the decision is the human's → `kb block <key> "reason"` and move on.
7. At the end, a one-line summary: how many in review, how many went back to To do after a
   discussion (`ask`), how many blocked.
