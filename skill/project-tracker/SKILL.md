---
name: project-tracker
description: Keep the user's project tracker up to date when starting, progressing, pausing, or finishing a work project. Use whenever you begin work on a project, finish a meaningful step, get blocked, or complete it. Categories are "cycle" (planned team work, e.g. "Add retries to the payments client"), "personal" (unplanned side projects, e.g. "Project tracker"), and "hackathon" (hackathon projects).
---

# Project tracker

A local HTTP server with a JSON API, at `$PROJECT_TRACKER_URL` when it's set and
`http://localhost:4321` otherwise. Start each command with
`T=${PROJECT_TRACKER_URL:-http://localhost:4321}`, since shell state may not carry over
between your commands. If `curl` can't connect, tell the user the tracker isn't running
and carry on with your main task. Don't start it yourself unless asked.

## Fields

- `name` – short project name (required)
- `category` – `cycle`, `personal`, or `hackathon` (required). If unsure which, ask the user; don't guess.
- `status` – `active` | `paused` | `done` | `aborted` (default `active`)
- `notes` – current state and the next step, in one or two lines. Replace it; don't keep appending history.
- `session` – links the project to the agent session doing the work, so the user can resume it. **Required** on every create and update; the server rejects requests without it. The server keeps a list of all linked sessions; sending the same one again just refreshes it.

The server answers an invalid field with the values it accepts.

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
"session": {"agent": "opencode", "id": "ses_abc123", "dir": "/path/to/repo"}
```

## Workflow

1. **Find the project before you add one.** Other sessions may already track the same
   work under another name. Check, in this order, and stop at the first match:
   1. **An id you were given** ("tracker project 6ed75a68" in your prompt or a handoff):
      update that one.
   2. **Your own session**, already linked (a resumed session):
      ```sh
      T=${PROJECT_TRACKER_URL:-http://localhost:4321}
      curl -s $T/api/projects | jq --arg id "<your session ID>" '[.[] | select(any(.sessions[]?; .id == $id))]'
      ```
   3. **The same repo**: projects with a session whose `dir` is in the repo you're working in
      (`select(any(.sessions[]?; .dir | startswith("<repo root>")))`). One repo can hold
      several projects, so read their names and notes before picking one.
   4. **The name**, loosely: same words, the same thing under another name.

   If exactly one project clearly fits, update it. If several might, or you aren't sure,
   ask the user which one (or whether it's new) instead of guessing. Create a project
   only when none fits.
2. **Create** only if it's truly new:
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s -X POST $T/api/projects -H 'Content-Type: application/json' \
     -d '{"name":"Add retries to the payments client","category":"cycle","notes":"Next: back off on 503s","session":{"agent":"opencode","id":"ses_abc123","dir":"/path/to/repo"}}'
   ```
3. **Update** (any subset of fields) using the `id` from the list:
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s -X PATCH $T/api/projects/<id> -H 'Content-Type: application/json' \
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

Filters: `?category=cycle`, `?status=active`. A single project: `GET $T/api/projects/<id>`.

Keep updates to meaningful moments (start, milestone, blocked, done), not every small step.
