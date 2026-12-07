---
name: project-tracker
description: Keep the user's project tracker up to date when starting, progressing, pausing, or finishing a work project. Use whenever you begin work on a project, finish a meaningful step, get blocked, or complete it, and when the user wants to save an idea for later. Categories are "cycle" (planned team work, e.g. "Add retries to the payments client"), "personal" (unplanned side projects, e.g. "Project tracker"), and "hackathon" (hackathon projects).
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

## Ideas

An idea is something the user hasn't started and may look at later ("save this idea",
"park this for later", a Slack thread or link they want to come back to). It is **not** a
project: don't create a project for it, and ideas never appear in the change log, the
check-in or reports.

1. **Check for duplicates:** `curl -s "$T/api/ideas?status=open"`. If one matches, add to it
   instead.
2. **Save it** with a short `title`, a `summary` of one to three sentences in the user's
   words (what it is, why it might matter), and every URL they gave in `links`. For a
   Slack link, read the message with your Slack tool if you have one and summarise it;
   keep the link either way. Don't add links the user didn't give.
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s -X POST $T/api/ideas -H 'Content-Type: application/json' \
     -d '{"title":"Cache test results between runs","summary":"Reruns repeat work. Could cache by input hash.","links":["https://example.com/thread"],"session":{"agent":"opencode","id":"<id>","dir":"<dir>"}}'
   ```
3. **Update** with `PATCH $T/api/ideas/<id>` (same fields plus your `session`). `links`
   replaces the whole list, so send the old links too.
4. **Starting it:** when the user says they're starting an idea, create a project for it
   (Workflow above), then mark the idea started with that project's id:
   `{"status":"started","project":"<project id>","session":…}`.
5. **Dropping it:** only when the user says so, `{"status":"dropped","session":…}`.
   Agents can't delete ideas.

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

## Report

Run this when the user asks what they did over a period ("weekly report", "what did I do
this week", "report for my 6-month review"). It only reads, so it needs no session.

1. **Pick the range** and say which you used. "This week" is Monday to today; "6 months"
   is six months back to today, unless the user gives dates. Dates are `YYYY-MM-DD` (UTC);
   `to` includes that whole day.
2. **Gather:**
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   curl -s "$T/api/history?from=<from>&to=<to>"   # every change in the range, oldest first
   curl -s $T/api/projects                          # current state of every project
   gh search prs --author=@me --created=<from>..<to> --json number,title,url,state,isDraft,repository --limit 200
   gh search prs --author=@me --merged-at=<from>..<to> --json number,title,url,state,repository --limit 200
   ```
   History events are `created`, `updated` (with `changes.<field>.from`/`to`),
   `reviewed` (confirmed in a check-in, nothing changed) and `deleted`. Merge the two PR
   lists by URL.
3. **Match PRs to projects:** a PR belongs to a project when its number appears in that
   project's notes (current or in history) for the same repo, or its repo matches the end
   of one of the project's session `dir`s (`…/owner/repo`). Put the rest under
   "Other PRs".
4. **Write it in the chat**, grouped by category: `cycle` (planned work) first, then
   `personal`, then `hackathon`. For each project with activity in the range: its status
   change (e.g. "active → done"), two to four bullets on what happened, taken from its
   notes in order, and its PRs (opened, merged, still draft) with links. Call out projects
   started, finished or aborted in the range. List projects that were only `reviewed`, or
   had no events, under "No movement".
5. For **6 months**, write a short paragraph per project instead of bullets, with its key
   PRs and a PR count, and open with totals (projects finished, started, aborted; PRs
   merged).

6. **Save it** so the user can find it on the page's Reports tab. `body` is the report as
   Markdown, exactly as you showed it. Saving the same `from`/`to` again replaces the old
   report, so save again after the user asks for edits.
   ```sh
   T=${PROJECT_TRACKER_URL:-http://localhost:4321}
   jq -n --arg title "Week of 2026-12-07" --arg from 2026-12-07 --arg to 2026-12-11 --rawfile body report.md \
     --argjson session '{"agent":"opencode","id":"<your session ID>","dir":"<dir>"}' \
     '{title:$title, from:$from, to:$to, body:$body, session:$session}' |
     curl -s -X POST $T/api/reports -H 'Content-Type: application/json' -d @-
   ```
   Write the Markdown to a temporary file first (not in the user's repo) and delete it
   after.

Use only what the data shows, and don't invent outcomes. History starts with its first
event; if the range starts earlier, say so, and use projects' `created` dates and current
notes for the earlier part.

Filters: `?category=cycle`, `?status=active`, `?stale=true`. A single project: `GET $T/api/projects/<id>`.

Keep updates to meaningful moments (start, milestone, blocked, done), not every small step.
