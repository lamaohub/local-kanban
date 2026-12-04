# kb, the database and scripts

Part of the kanban skill: the technical rules behind its short lines.

- **Going into the database directly: it is `data/kanban.db`, NOT a `kanban.db` in the repo root.**
  Gotcha: `sqlite3 <path>` SILENTLY creates an empty file when nothing is there, so a typo leaves a
  junk 0-byte `.db` in a clean repository. Check the path before running it, and look at
  `git status` after any sqlite session.
- Read task details with `kb show`/`kb take`, not `curl /api/tasks…|jq`: descriptions contain raw
  newlines and a shell JSON parser chokes on them. If you truly need the API, save the response to
  a file and parse it leniently (`python3 … strict=False`).
- **Bulk-create tasks or comments with a script** (`subprocess.run([kb,'add',…])` / `execFile`)
  rather than assembling shell commands: backticks, quotes and newlines get mangled by the shell.
  `kb add` prints the key as the first word of its output — take it and attach labels with `kb lbl`.
- **Bulk moves (`kb mv`/`kb review`) from a script must check `returncode`, not printed output**: a
  rejected move exits non-zero. Verify with `kb p` at the end that the counts add up.
- `kb: board is not responding` → restart the board's server (`pm2 restart kanban` / `npm start`),
  wait two seconds and retry once. **Exit codes are distinct: `1` — the board is down (a restart
  and a retry make sense), `2` — the request was rejected (retrying is pointless, read the
  message), `3` — `kb` itself broke (stack trace under `KB_DEBUG=1`), `4` — the board answered,
  but with a failure of its own (5xx), with something that is not JSON, or it broke off in the middle
  of the answer (what was asked may or may not have happened). Gate on the code, not on
  the message text.** Code `4` is worth reading closely: it means the board falls over on this
  request, or `KB_URL` points at something that is not the board at all.

## The `kb` commands: full reference

The core has the short list; here is what each command prints and its fine points.

```
kb take <proj>                # take the next task from todo → prep (a card the human pinned,
                              # 📌 in the output, is taken first); prints the description,
                              # the checklist as "- [ ] item" / "- [x] item" lines (that IS the
                              # spec — do every open item, and verify them one by one before
                              # review), the issue as "issue: #N <link>" (#N goes into commit
                              # messages; kb show prints the same line), EVERY note the
                              # human left since your last report, dated — "> 👤 [2026-09-02 11:30]
                              # …" (if the task was sent back, act on them!) and the paths of
                              # attached screenshots as "📎 <path>" — OPEN those with Read, they
                              # are context for the task.
                              # started writing code → kb mv <key> doing.
kb review <key> "note"        # move to review, then leave the note. A rejected move stores no note
                              # (backlog and todo cannot go straight to review — go through prep or
                              # doing first; prep→review is fine). Comments are not de-duplicated:
                              # a second kb review on a task in review adds a second note.
kb p                          # projects: slug (PREFIX) b0 t2 pp0 d1 dp0 r1 ✓5 !1  (pp = prep)
kb ls <proj> [-s st] [-a]     # tasks (without -a, backlog/done/cancelled are hidden); 📌 = pinned
                              # by the human — it needs attention
kb show <key> [<key> …]       # details + checklist + issue + comments: the last five plus every
                              # human note since your last report. Marks: 🤖 yours, 👤 the
                              # human's, ⎇ a commit stat the board attached by itself (not the
                              # human speaking), ☑ the record of an answer the human gave you
                              # from the card (you already got it — nothing new to act on).
                              # "… N more comments not printed" = the rest are
                              # on the board — nothing is dropped silently.
                              # Several keys: the cards in that order, a line of --- between them.
                              # A wrong key refuses before anything is read; a task the board
                              # refuses stops the command there, and stderr says
                              # "stopped at <key>: N of M printed", the rest not read, code not 0.
                              # "<key> is cut short" = its comments did not load: the card is partial.
kb add <proj> "title" [-d "desc"] [-p high|med|low] [-s todo]   # goes to backlog by default!
kb mv <key> todo|prep|doing|ready|deploy|review   # never done/cancelled: those are kb done / kb cancel
kb done <key> · kb cancel <key> · kb pri <key> high|med|low|none
kb lbl <key> +bug -ui         # labels: bug docs duplicate enhancement ui feature security noclaude ask …
                              # noclaude = done by hand (without Claude) → counted separately on the dashboard;
                              #   such a task is the human's: kb take never gives you one
                              # ask = ask clarifying questions and WAIT for an answer before starting
                              #       (see Special cases)
                              # check = a check task the board made (see Special cases) — not yours to put
                              # ⚠️ only labels from the palette (LABELS in github.js): kb lbl / kb add
                              #    reject an unknown label immediately (exit code 2). A genuinely new
                              #    label goes into the LABELS palette first, and into the core SKILL.md.
kb desc <key> "description"   # set or overwrite a task description (used when grooming the backlog)
kb note <key> "text"          # a standalone comment (rarely needed — kb review covers it)
kb check <key> <n>            # tick checklist item n (from 1, in the order show/take print them)
                              # · kb uncheck <key> <n> clears it. Answers "- [x] item (2 open)"
kb link <key> <key> [child|parent]   # link two tasks (the board draws a line); `child` makes the
                              # second task a sub-task of the first, `parent` its parent, no word
                              # = plain related · kb unlink to unlink
kb plan <key> [<file>|-]      # an epic's plan on the board: no file — print the current one; a file (or -
                              # for stdin) — keep it as the next version (--versions lists them,
                              # --version N prints an earlier one); kb show carries one "plan:" line
kb add <proj> "title" --epic <key> --batch <n|"title">   # a sub-task straight into a batch of an epic
                              # (a title not there makes the batch at the end)
kb batch <key> <n|"title"|-> [--epic <key>]   # move a sub-task to another batch of its epic, - = none
kb block <key> "why" · kb unblock <key>
kb info <proj>                # path, deploy_skill, server, pm2, domain, the project's description
                              # (the owner's context for work — read it) and "docs: CLAUDE.md,
                              # README.md" — the documents to read before the task; "docs: no
                              # CLAUDE.md — read README.md instead" is a signal, not an empty line
kb svc <proj>                 # live status of the project's services (local pm2 or your own PANEL_URL)
kb sync                       # state of the sync queue (or "sync is off" in local-only mode)
```
