---
name: kanban
description: Local kanban task board (the `kb` CLI, localhost:3100). Triggers — "what's on the board", "add a task", "work through project X", "do TIC-3", "take the next task", "accept TIC-3", "send TIC-3 back", "show the board", "block this task". Statuses and comments are mirrored to GitHub automatically (when sync is configured) — you never have to think about it.
---

# Kanban (kb)

Every task lives in a local SQLite database behind the `kb` CLI; GitHub (issues + Projects v2) is an optional
background mirror — ignore it. Tasks are addressed by key: `TIC-3` (project prefix + number), case does not matter.

Statuses: `backlog` → `todo` → `prep` → `doing` → [`ready` →] `deploy` → `review` → `done` (+ `cancelled`); blocked
is a flag. `prep` is where you study the task before code — the work timer runs only in `doing` and `deploy`.
`kb take` puts a task in `prep`; the moment you start writing code, `kb mv <key> doing`. `ready` exists where
`kb info` says "ships on the word" (step 4). **Claude takes a task as far as `review` and stops**; only the user
moves it to done/cancelled — except a check task (see Special cases).

**The full texts live next to this file, in `references/`.** The core gives each rule a line; when you reach the
case, open the file first:

| When | File |
|---|---|
| a step of the loop does not answer your case (reasons, exceptions, commits) | [work-cycle.md](references/work-cycle.md) |
| what a `kb` command prints, exit codes, bulk commands, the database | [kb-tech.md](references/kb-tech.md) |
| a special case from the list below | [special-cases.md](references/special-cases.md) |
| a check task (label `check`) | [check-task.md](references/check-task.md) |
| verifying the result; the board's own UI in a browser | [verification.md](references/verification.md), [board-ui.md](references/board-ui.md) |
| a user command (accept, send back, do) | [human-commands.md](references/human-commands.md) |
| a new project | [new-project.md](references/new-project.md) |

## Commands

```
kb take <proj>          # next task from todo → prep (📌 pinned first); prints the description, the checklist
                        # "- [ ] item" (that IS the spec: do and verify every item), "issue: #N <link>",
                        # links ↑↓↔, EVERY human note since your last report "> 👤 [date] …" (act on them
                        # first) and screenshots "📎 <path>" (open them with Read)
kb show <key> [<key> …] # the same without a status change + comments (🤖 yours, 👤 the human's, ⎇ a commit
                        # stat the board attached, ☑ an answer you already got); several keys in order
kb review <key> "note"  # to review, then the note; a rejected move stores no note (backlog/todo → prep first)
kb p · kb ls <proj> [-s st] [-a]   # projects with counters; tasks (backlog/done/cancelled hidden without -a)
kb add <proj> "title" [-d "desc"] [-p high|med|low] [-s todo]   # goes to backlog by default!
kb mv <key> todo|prep|doing|ready|deploy|review · kb done · kb cancel · kb pri <key> high|med|low|none
kb lbl <key> +bug -ui   # palette labels only (else exit 2): bug docs duplicate enhancement ui feature security
                        # noclaude (the human's own work) ask (questions first) check (not yours to put) …
kb desc <key> "…" · kb note <key> "…" · kb block <key> "why" · kb unblock <key>
kb check <key> <n> · kb uncheck <key> <n>   # checklist item n, from 1 (a «- [ ]» of the description too)
kb link <key> <key> [child|parent] · kb unlink
kb plan <key> [<file>|-] · kb add … --epic <key> --batch <n|"title"> · kb batch <key> <n|"title"|->
kb info <proj>          # path, deploy_skill, server, domain, the owner's description and "docs:" — read them
kb svc <proj> · kb sync
kb profiles · kb profile add|edit <name> [--mcp a,b|all] [--plugins-off x@m|none] [--artifacts on|off]
kb profile board <name|none> · kb profile project <proj> <name|none>   # what a Claude the board starts gets
```

Exit codes: `1` — the board is down (restart it, retry once), `2` — rejected (read the message, do not retry),
`3` — `kb` broke (`KB_DEBUG=1`), `4` — the board failed on this request or `KB_URL` is not the board. Gate on the
code, not on the text. Details — [kb-tech.md](references/kb-tech.md).

## A new project goes on the board FIRST (hard rule)

Creating or starting a new project (folder, site, bot, service) — register it on the board before any task or
code, through `POST /api/projects` (not raw SQL), and verify with `kb info <slug>`, `kb p` and `kb sync` — otherwise
the work happens off the board, with no task key and no deploy metadata. How — [new-project.md](references/new-project.md).

## The working loop ("work through project X")

**When the prompt lists specific keys** (the 📋 button on "To do") those are SPECIFIC tasks, not a queue.
**Read ALL of them before starting the first** — `kb show <key> <key> …` in one go (not `kb take`): tasks of one batch often
answer each other. Then plan the order, take together what is solved together, and **move each to prep right
away** (`kb mv <key> prep`). `<key> is already taken: it is in prep` — another Claude session holds it: leave it,
say so, go on. A `noclaude` task is the human's: leave it unless they asked for it in chat. A dated
`> 👤 … Send back: …` — act on it FIRST. Use `kb take X` only for "work through project X" without keys.

1. `kb take X`. "empty" → report and stop; "empty (N blocked)" / "empty (N by hand: …)" — the column is not empty:
   report what holds it, and stop.
2. **HARD RULE — even for a one-line change:** `kb info X` → `path`; read the project's `CLAUDE.md` (none — its
   `README.md`, `EXPERIMENTS.md` or `docs/`). **Do NOT read the deploy skill at the start** — its time is step 4.
   **Earlier only when the task is about production** (a server incident, logs, ssh, a server config or secret, a change that takes a file the server writes out of git):
   then the skill at `deploy_skill_path` and its fitting `references/` procedure before the code. **Change documented code —
   update the document in the SAME commit.** **Before the first edit of a file → `kb mv X doing`**, not in one command with the commit.
3. Before EACH commit, not just the first: `git fetch` and `git rev-list --left-right --count @{u}...HEAD` — the
   left number must be 0 (someone pushed meanwhile — rebase first). Commit with the issue: `git commit -m "… (#<N>)"` (or `owner/repo#<N>`) — the board attaches the commit stat by
   it; the card's "on main" mark goes by the first task key of the subject (`TIC-3 fix`, `fix (TIC-3)`). No issue (sync off) — move
   to `doing` BEFORE the commits. Use `git -C <path>`. Not under git — skip. Several tasks in one file — one commit
   naming both issues (`… (#A, #B)`) or one task at a time; already interleaved — see the reference below.
4. "ships on the word" in `kb info` — after the commit `kb mv <key> ready` and stop until the human's word
   (nothing to ship — `kb review` from `ready`). **When you ask whether to ship, name the keys of ALL your tasks in `ready`,
   the older ones too; "ship it" then means every one you named.** **After the word, or without the gate** — with a `deploy_skill`: `kb mv <key> deploy` → read the
   skill at `deploy_skill_path` whole, before the first deployment command → step 5. Without one — step 5.
5. Tick checklist items as you finish them (`kb check`); before review each is ticked or named in the note as
   not done. `kb review <key> "<two plain sentences: what the problem was, how you solved it>"` → the next task.
6. Stuck, or the decision is the human's → `kb block <key> "reason"` and move on.
7. At the end, a one-line summary: how many in review, back in To do after a discussion (`ask`), blocked.

The fine points of each step — [work-cycle.md](references/work-cycle.md).

## Grooming the backlog

Prompt `Groom the backlog [of X] (grooming mode):` + keys (📋 on "Backlog"). No code, no status moves — **every task
stays in the backlog**; the goal is to declutter and prepare. For each key: `kb show`; no description → `kb desc` in
one or two sentences, inventing nothing; `kb pri` by meaning (unclear — leave it) and `kb lbl`; anything unclear →
ask via `kb note`, do not guess. One line of summary at the end.

## User commands ([human-commands.md](references/human-commands.md))

"accept X" → `kb done X` · "cancel X" → `kb cancel X` · "do X" → `kb show X`, `kb mv X prep` right away, steps 2–6 ·
"send X back: …" → `kb mv X doing`, **reproduce the exact scenario of the note first**. The user's words in your
terminal bring a handed-in task back to `doing`: hand it in again, name its status from `kb show`.

## Special cases ([special-cases.md](references/special-cases.md))

Your case is here — open the file for what to do:
- the `ask` label — BLOCKING: questions in chat before any code; the turn passes back with the work not done →
  `kb note` with the outcome and `kb mv <key> todo`;
- an unrelated problem found — `kb add` a task and ask in chat; related tasks — together, `kb link`;
- a plan for a big task (epic) — a file through `kb plan`, stages become batches the person starts;
- a discussion task without code — the full answer in `kb note`, then `review` (with `ask` — `todo`);
- a check task (label `check`) — the one case you move tasks to `done`: read [check-task.md](references/check-task.md) first;
- "is the service alive" — `kb svc <proj>`.

**Verifying the result:** text and config — curl/grep; compiled code — a build; **layout and anything visible — a
screenshot, desktop and mobile** ([verification.md](references/verification.md)).

## Token rules (hard)

- Never dump the whole board into the chat: one action, one line of `kb` output, no retelling. `kb show` only when
  you need the description in order to work.
- The review comment is **exactly two plain sentences, no jargon**: (1) what the problem was, (2) how you solved it.
- The final chat message is one line per task: `TIC-3 review — summary board is ready`.
- Task details through `kb show`/`kb take`, never `curl /api/tasks…|jq`; bulk `kb` from a script that passes
  arguments as a list and gates on the exit code. The database is `data/kanban.db`, not one in the repo root.
- The web board (http://localhost:3100) is for the human — do not open it, do not scrape it.
