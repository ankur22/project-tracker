# Project tracker

A small local board for work projects, kept up to date by the coding agents that work on
them. Each project has a category, a status, a one or two line note with its next step,
and links to the agent sessions that worked on it, so any of them can be resumed.

- **Categories:** `cycle` (planned team work), `personal` (side projects), `hackathon`.
- **Statuses:** `active`, `paused`, `done`, `aborted`.

It's one Node.js file with no dependencies, a single HTML page, and an agent skill.

## Run it

Needs Node.js 14.17 or later.

```sh
node server.js
```

Then open http://localhost:4321. The data lives next to `server.js` (or next to `DB`):
`projects.json` for the projects, `history.jsonl` for a log of every change,
`reports.json` for saved reports, and `ideas.json` for ideas. The server creates them on the first write, and
`.gitignore` keeps them out of the repository.

| Variable | Default | |
|---|---|---|
| `PORT` | `4321` | port to listen on |
| `DB` | `./projects.json` | where the projects are stored |

### Start it at login (macOS)

Save this as `~/Library/LaunchAgents/local.project-tracker.plist`, with the paths
changed to yours:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.project-tracker</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/path/to/project-tracker/server.js</string>
  </array>
  <key>WorkingDirectory</key><string>/path/to/project-tracker</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/you/Library/Logs/project-tracker.log</string>
  <key>StandardErrorPath</key><string>/Users/you/Library/Logs/project-tracker.log</string>
</dict>
</plist>
```

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.project-tracker.plist
launchctl kickstart -k gui/$(id -u)/local.project-tracker   # restart after changing server.js
```

`index.html` is read on every request, so changes to the page only need a reload.
Changes to `server.js` need a restart.

## The web page

- Three columns, one per category, and tabs for **Active & paused**, **Done** and
  **Aborted**.
- **Ideas** lists open ideas with their links; set one to `dropped` to fold it away.
  Started and dropped ideas sit in a collapsed list underneath.
- **History** shows every change in a date range (this week by default), grouped by
  project. A bar chart shows how many changes happened each day, or each week for ranges
  over a month; click a bar to narrow the range to it. Each project gets a small strip of
  the same bars, so you can see which days it moved. Check-in confirmations don't count.
- **Reports** lists the reports agents have saved, newest first.
- Change a project's status, category or notes in place; changes save straight away.
- **copy resume** copies the command that resumes a linked session, e.g.
  `cd '<dir>' && opencode -s '<id>'`.
- The page refreshes every 10 seconds to pick up agents' changes, unless you're typing.
- Projects that haven't been updated for a while get a **stale** badge.

## Weekly check-in

The skill's **Check-in** section has an agent go through every active and paused
project, stale ones first, as one numbered list, and applies the changes you reply with.
To run it every week, schedule a prompt like this in your agent:

> If my calendar has an out-of-office event today, stop. Otherwise run the
> project-tracker skill's check-in.

The scheduled run has to happen on the machine running the tracker. Cloud and
sandboxed schedulers can't reach its `localhost` or the user's skills.

Projects are added by agents (or the API), not from the page. To remove one, set it to
`aborted`.

## Ideas

Things you haven't started but may come back to. Ask an agent to save one ("save this
idea", with any Slack or web links); it writes a short summary and keeps the links.
Ideas aren't projects: they're kept apart, and they never appear in the change log,
the check-in or reports. When you start on one, the agent creates a project for it and
marks the idea `started` with a link to that project.

## Reports

Ask an agent for a weekly report or a report for a longer period, such as six months.
The skill's **Report** section has it combine the tracker's change log with the GitHub
PRs you opened and merged in that range (using `gh`), group the work by category, write
the report in the chat, and save it to the Reports tab. Saving a report for the same
range again replaces it. History starts when the server first records a change.

## Agent skill

`skill/project-tracker/SKILL.md` tells agents when and how to update the tracker: find
an existing project before creating one, keep the notes to the current state and next
step, link their session, and never delete. Install it by linking it into your agents'
skills folder:

```sh
ln -s "$PWD/skill/project-tracker" ~/.agents/skills/project-tracker
```

Supported agents: OpenCode, Claude Code, Codex and pi. If the tracker doesn't run at
`http://localhost:4321`, set `PROJECT_TRACKER_URL` in your agents' environment.

## API

JSON over HTTP at `http://localhost:4321/api/projects`.

| Request | |
|---|---|
| `GET /api/projects` | all projects; filter with `?category=`, `?status=` and `?stale=true` |
| `GET /api/projects/<id>` | one project |
| `POST /api/projects` | create: `name` and `category` required, `status` and `notes` optional |
| `PATCH /api/projects/<id>` | update any of `name`, `category`, `status`, `notes` |
| `DELETE /api/projects/<id>` | delete (the web page only) |
| `GET /api/history` | changes, oldest first; filter with `?from=`, `?to=` (`YYYY-MM-DD`, UTC, `to` inclusive) and `?project=` |
| `GET /api/ideas` | ideas, newest first; filter with `?status=` (`open`, `started`, `dropped`) |
| `POST /api/ideas` | save an idea: `title` required; `summary`, `links` (http(s) URLs) and `session` |
| `PATCH /api/ideas/<id>` | update `title`, `summary`, `links` (replaces the list), `status`; `started` needs `project`, the id of an existing project |
| `DELETE /api/ideas/<id>` | delete (the web page only) |
| `GET /api/reports` | saved reports, newest first |
| `GET /api/reports/<id>` | one report |
| `POST /api/reports` | save a report: `title`, `from`, `to` (`YYYY-MM-DD`), `body` (Markdown) and `session`; replaces any report with the same `from` and `to` |

Every `POST` and `PATCH` from an agent must name the session doing the work, or it's
refused:

```json
"session": {"agent": "opencode", "id": "ses_abc123", "dir": "/path/to/repo"}
```

`agent` is one of `opencode`, `claude`, `codex`, `pi`; `dir` is where the session was
started. Sending the same session again refreshes its link. A `PATCH` with
`"review": true` (a check-in on the user's behalf) still needs the session but doesn't
link it.

A project is `stale` when it hasn't been updated for 3 days while `active` or 14 days
while `paused`. `GET` responses include `"stale": true|false`, and the page shows a badge.

Requests with the `X-Tracker-UI: 1` header, which the page sends, may leave out the
session and may delete. The header keeps agents from deleting projects by mistake; it
isn't access control.
