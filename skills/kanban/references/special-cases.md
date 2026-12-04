# Special cases: full text

The core lists each case in one line; here is what to do and why.

- **The `ask` label on a task** (visible in `kb show`/`kb take` output) → this is a BLOCKING step:
  study the task in `prep`, then ask your clarifying questions in chat — how you understood the
  task, what you intend to change and where — EVEN IF everything looks obvious, and WAIT for an
  answer. Do not move to `doing` or write code until the human replies.
  **How an `ask` task ends.** Agreed and done → the normal loop up to `review`. The turn passes to
  the human with the work NOT done — you hand it back with questions, you proposed options and the
  choice is theirs, they postponed it → `kb note <key> "…"` with the outcome of the discussion (what
  you asked, what the human answered, what was agreed, what is still open) and **`kb mv <key>
  todo`**; when they answer in chat, `kb mv <key> prep` and carry on. Not `review`: that column holds
  finished work, and a bare proposal there reads as delivered. Not left in `prep` either: only Claude
  moves that column, so the human cannot pull the card out, and your turn with the questions may be
  the last one in the session. The note is mandatory — the chat does not survive between sessions,
  and the next one would start the discussion from scratch.
- **You found an unrelated problem along the way** → do not fix it silently. Create a task
  (`kb add <proj> "..." -d "..."`) and ask in chat: do it now, defer it, or is it for the human.
- **Related tasks solved together** → take both at once (both in doing), fix them in one pass and
  link them with `kb link`. `kb show`/`kb take` print a task's links as `↑ parent KEY title
  (status)`, `↓ subtask …`, `↔ related …` — look at them before you start: a linked task in To do
  is usually meant to go together with this one, and a parent explains why the task exists.
- **A plan for a big task** (an epic) → write it as a markdown file and keep it on the board with `kb plan <key>
  <file>`, never as notes on the card: each write is a version, the person opens it from the card. In the card one
  line at most — "plan v3 on the board". Its stages become the epic's batches: create the sub-tasks with
  `kb add <proj> "…" --epic <key> --batch "Stage 1 …"`; the person starts each batch from the epic's card, in portions.
  `kb show <epic>` prints the batches; the epic itself is never `kb take`n — it moves to Review by itself once every
  task of its batches is accepted. Questions about the plan go to the chat, not into the plan.
- **A discussion or question task** (no code): study it in `prep`, put the full answer in
  `kb note <key> "..."`, then `kb mv <key> review`. **With the `ask` label it goes back to `todo`
  instead** (see above): there the discussion is a step before the work, not the work itself. You
  write no code and do not move it to done.
- **A check task (the `check` label): the user hands acceptance over** — the one case where you move tasks to `done`,
  and only the ones its description lists, each with a check of its own, failures simulated and the code broken in a
  copy. Read [references/check-task.md](check-task.md) before you start one.
- A "check whether the service is alive" task → `kb svc <proj>` (one line per service, no ssh).
- Work time is measured for you: doing/deploy runs the timer, review/done stops it.
- **Verifying the result:** text and config — curl/grep; compiled code — a build; **layout and anything visible — a
  screenshot, desktop and mobile** (curl and grep never catch a broken layout). How — [references/verification.md](verification.md);
  driving the board's own UI in a browser — [references/board-ui.md](board-ui.md).
