---
name: project-tracker
description: Update Ankur's project tracker when starting, progressing, pausing, or finishing a work project. Use whenever you begin work on a project, finish a meaningful step, get blocked, or complete it. Categories are "cycle" (planned team/department cycle work, e.g. "Screenshots for synthetic monitoring"), "personal" (unplanned work-related side projects, e.g. "Project tracker"), and "hackathon" (hackathon projects).
---

# Project tracker

A local HTTP server at `http://localhost:4321` (JSON API) that starts at login. If `curl` fails to connect, tell the user the tracker is not running (`launchctl kickstart gui/$(id -u)/com.ankur.project-tracker`) and continue your main task. Do not start it yourself unless asked.

## Fields

- `name` – short project name (required)
- `category` – `cycle`, `personal`, or `hackathon` (required). If unsure which, ask the user; do not guess.
- `status` – `active` | `paused` | `done` | `aborted` (default `active`)
- `notes` – current state and the next step, in one or two lines. Replace it; don't keep appending history.
- `session` – links the project to the agent session doing the work, so the user can resume it. **Required** on every create and update; the server rejects requests without it (see below). The server keeps a list of all linked sessions; sending the same one again just refreshes it.

## Your session

Find your own session ID from the variable for the agent **you are** (several may be set if one agent runs inside another):

| You are  | `agent`    | ID variable              |
|----------|------------|--------------------------|
| OpenCode | `opencode` | `$OPENCODE_SESSION_ID`   |
| Claude   | `claude`   | `$CLAUDE_CODE_SESSION_ID`|
| Codex    | `codex`    | `$CODEX_THREAD_ID`       |
| pi       | `pi`       | `$PI_SESSION_ID`         |

`dir` is the directory the session was started in (where the user must `cd` to resume it), usually your initial working directory. If the variable is empty, don't invent an ID: skip the tracker update and tell the user.

```json
"session": {"agent": "opencode", "id": "ses_abc123", "dir": "/Users/ankuragarwal/go/src/github.com/grafana/k6"}
```

## Workflow

1. **Find the project before you add one.** Other sessions may already track the same
   work under another name. Check, in this order, and stop at the first match:
   1. **An id you were given** ("tracker project 6ed75a68" in your prompt or a handoff):
      update that one.
   2. **Your own session**, already linked (a resumed session; use your agent's ID
      variable from the table above):
      ```sh
      curl -s localhost:4321/api/projects | jq --arg id "$OPENCODE_SESSION_ID" '[.[] | select(any(.sessions[]?; .id == $id))]'
      ```
   3. **The same repo**: projects with a session whose `dir` is in the repo you're working in
      (`select(any(.sessions[]?; .dir | startswith("<repo root>")))`). One repo can hold
      several projects, so read their names and notes before picking one.
   4. **The name**, loosely: same words, the same thing under another name.

   If exactly one project clearly fits, update it. If several might, or you aren't sure,
   ask the user which one (or whether it's new) instead of guessing. Create a project
   only when none fits.
2. **Create** only if it is truly new:
   ```sh
   curl -s -X POST localhost:4321/api/projects -H 'Content-Type: application/json' \
     -d '{"name":"Screenshots for synthetic monitoring","category":"cycle","notes":"Next: wire up capture in probe","session":{"agent":"opencode","id":"ses_abc123","dir":"/path/to/repo"}}'
   ```
3. **Update** (any subset of fields) using the `id` from the list:
   ```sh
   curl -s -X PATCH localhost:4321/api/projects/<id> -H 'Content-Type: application/json' \
     -d '{"notes":"PR #123 open, waiting for review","session":{"agent":"opencode","id":"ses_abc123","dir":"/path/to/repo"}}'
   ```
   - Finished → `{"status":"done"}`. Blocked or parked → `{"status":"paused"}` with the reason in `notes`.
   - Dropped → `{"status":"aborted"}` with the reason in `notes`, but only when the user says
     the project is dropped; it's how projects get removed from the board.
4. **Never delete** projects (the server refuses deletes from agents).
   If the user asks you to merge two duplicates, fold the other's notes and next step into
   the one to keep, then mark the other `aborted` with `notes` "Merged into <id>".
5. **Hand the id on.** When you write a prompt or handoff for another session working on
   the same project, include "tracker project <id>" so it updates this one.

Filters: `?category=cycle`, `?status=active`. A single project: `GET /api/projects/<id>`.

Keep updates to meaningful moments (start, milestone, blocked, done), not every small step.
