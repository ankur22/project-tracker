---
name: project-tracker
description: Keep the user's project tracker up to date when starting, progressing, pausing, or finishing a work project. Use whenever you begin work on a project, finish a meaningful step, get blocked, or complete it. Categories are "cycle" (planned team work, e.g. "Add retries to the payments client"), "personal" (unplanned side projects, e.g. "Project tracker"), and "hackathon" (hackathon projects).
---

# Project tracker

A local HTTP server with a JSON API, at `$PROJECT_TRACKER_URL` when it's set and
`http://localhost:4321` otherwise. Start each command with
`T=${PROJECT_TRACKER_URL:-http://localhost:4321}`, since shell state may not carry over
between your commands. If `curl` can't connect, tell the user you couldn't reach the
tracker (it may be down, or you may be in a sandbox that can't reach their machine's
`localhost`; don't claim which) and carry on with your main task. Don't start it yourself unless asked.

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

## Check-in

Run this when the user asks for a tracker check-in (a weekly scheduled task does). It covers
every `active` and `paused` project, not only stale ones. A project is **stale** when it
hasn't been updated for 3 days (`active`) or 14 days (`paused`); the server marks it with
`"stale": true`. Ask about stale ones first and say they're stale.

1. List them, stale first:
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s $T/api/projects | jq '[.[] | select(.status == "active" or .status == "paused")] | sort_by(.stale | not)'
   ```
   If there are none, say so and stop.
2. Show them as one numbered list, each line with its number, `id`, name, category, status,
   days since `updated` (mark stale ones), and the current `notes`:
   ```
   1. [a1b2c3d4] Add retries to the payments client (cycle, active, 4d, stale): PR #123 open. Next: address review comments.
   ```
   Then ask the user to reply with changes by number or id, e.g. "1 pause, 3 done,
   5 next: build the panel, rest on track". Options per project: still on track, new next
   step, pause (or, for a paused project, back to active), done, aborted. Projects they
   don't mention are skipped. Keep the numbering for the rest of the session.
3. Update each answered project with `"review": true` and your session:
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s -X PATCH $T/api/projects/<id> -H 'Content-Type: application/json' \
     -d '{"status":"paused","notes":"Waiting on API review; next: …","review":true,"session":{"agent":"claude","id":"<id>","dir":"<dir>"}}'
   ```
   `review` keeps your session off the project's session list (you didn't work on it), and
   any update clears `stale`. "Still on track" with nothing new is `{"review":true,"session":…}`.
   Don't touch skipped projects.
4. Finish with one line per project: what changed.

For the rest of a check-in session, treat any change the user asks for in chat ("pause 2",
"unpause a1b2c3d4", "X is done", new notes) the same way: find the project by number, id
or name, `PATCH` it with `"review": true`, and confirm what you changed. Unpausing is `{"status":"active"}`.

Filters: `?category=cycle`, `?status=active`, `?stale=true`. A single project: `GET $T/api/projects/<id>`.

Keep updates to meaningful moments (start, milestone, blocked, done), not every small step.
