# Architecture

How Switchboard is put together. For installing it, see [notes/deploy.md](notes/deploy.md); for the client API, see
[notes/api.md](notes/api.md); for what the Claude Code CLI does as Switchboard drives it, see
[notes/claude-cli.md](notes/claude-cli.md).

## The pieces

One TypeScript workspace (npm workspaces). Node 24 runs the TypeScript directly, so nothing is compiled except the web
app.

| Package | Runs on | Job |
|---|---|---|
| `protocol` | shared | Message schemas (zod, strict) for runner↔coordinator, coordinator↔client and Claude's control protocol |
| `runner` | every machine | Starts and holds `claude` processes, relays their input and output, enforces its own project allowlist |
| `coordinator` | the hub | Threads, tasks, routers, approvals, Web Push, usage, the client API and `/ws`; serves the built web app |
| `web` | the browser | The React app (phone first, responsive, installable), built to static files the coordinator serves |
| `deploy` | setup scripts | Pure logic for configs, LaunchAgents, systemd units, the Windows start-up task and the release check |

`testing/fake-claude.cjs` stands in for `claude` in every automated test.

## Processes and network

```
phone / browser ──HTTPS + WS──► tailscale serve (hub) ──► coordinator 127.0.0.1:7700
coordinator ──WS──► runner on the hub          127.0.0.1:7710
coordinator ──WS──► runner on each machine     <tailscale IP>:7710
```

- The hub runs the coordinator and a runner as two separate processes, so restarting the coordinator never ends a
  running task. Routers run inside the hub's runner for the same reason.
- Clients reach the coordinator only through `tailscale serve`, which gives the app a real `*.ts.net` certificate
  (needed for service workers, Web Push and the home-screen app) and adds the caller's Tailscale login to each request.
  Funnel is never used. The exception is the one-computer try-out (`"access": "local"`): no Tailscale, the coordinator
  and its runner on 127.0.0.1, and only direct requests from that computer let in (api/auth.ts `checkLocal`).
- Runners listen on their Tailscale address (the hub's on 127.0.0.1) and accept only the hub.

## Runner

The runner holds no opinions: it starts Claude in allowed projects and relays lines. Every decision belongs to the
coordinator.

- **The allowlist.** Its config lists projects (`name → folder`) and project roots (every subfolder is a project). The
  coordinator only ever sends a project *name*; the runner resolves it from its own config, so even a compromised
  coordinator cannot start Claude anywhere else. Paths are resolved (case, `..`, symlinks, junctions) before any
  comparison.
- **No free-form arguments.** A `spawn` request carries a kind (`task` or `router`), project, permission mode, resume
  id, fork flag and model; the runner builds the `claude` command line itself. Unknown fields are rejected.
- **Output survives.** Each output line gets a sequence number and is appended to a per-process log, so the
  coordinator can `attach` from any seq after a disconnect. Processes keep running when the coordinator goes away;
  after a runner restart, processes from the previous run are reported as lost.
- **Sessions.** It lists and previews the existing Claude Code sessions of a project (`~/.claude/projects/…`), so they
  can be continued (forked by default, since a live session belongs to whoever has it open). For the Import screen it
  also reads Codex's sessions (`$CODEX_HOME`, default `~/.codex/sessions/…`; [notes/codex-sessions.md](notes/codex-sessions.md))
  whose folder is the project's. Session files are only ever read, streamed with bounded lines, so a huge or damaged
  file is safe.
- `GET /health` reports the OS, versions, whether Claude is signed in, the projects and how busy it is.

## Coordinator

- **Machine links.** One WebSocket per runner, with a heartbeat, reconnection with backoff, and re-attaching to every
  live task after a reconnect. A runner with a different `PROTOCOL_VERSION` is shown as incompatible.
- **Protocol driver.** One per task. It speaks Claude Code's stream-json control protocol over the runner link, stores
  Claude's output as events, and answers permission requests with the user's decisions.
- **Store.** SQLite (`node:sqlite`, built in): machines, threads, tasks, events (contiguous seq per thread or task),
  approvals, push subscriptions, uploads, the audit log and router state.
- **Client API.** REST plus one WebSocket (`/ws`) for live updates. Every request must carry an allowed Tailscale
  login. See [notes/api.md](notes/api.md).
- **Push.** Web Push for approvals, finished or failed tasks, sign-in problems and usage-limit pauses. While the app is
  in use on any device, no pushes go out.
- **Usage.** Plan usage (the 5-hour and weekly limits) is read from the rate-limit event every Claude turn prints, so
  the meters refresh while Claude works and cost nothing extra. Each machine has its own reading; the sidebar's Usage
  view shows the machine being worked on: with the Router and a task side by side, the task's (even with the Router
  focused), with only the Router, the router's.

## Threads, the router and tasks

- A **thread** is a conversation. Each has its own **router**: a long-lived `claude` session on the hub that has no
  built-in tools (no Bash, no file edits), only Switchboard's MCP tools at `/mcp`. All real work happens in visible
  **tasks**.
- The router's tools list machines and projects, start, message and stop tasks, read their status and results, hand
  work from one machine to another with a short brief, and list and resume existing sessions. The coordinator enforces
  limits in the tools themselves: a few automatic task starts per user message, and a few running tasks per machine
  (more queue).
- When a task the router started finishes a turn, fails, needs the user or pauses, the router is told and can chain
  the next step. It is told about tasks the user started directly (`@machine …`) too; while the router is not running,
  those notices wait (without starting it) and go with its next message.
- **Tasks can start tasks** with their own `start_task` tool (the task MCP server), only after the user approves a card
  that shows the machine, project, mode and prompt. The new task appears in the same thread, marked with the task that
  started it; it never gets more permission than that task (no Bypass from an Auto task), and the coordinator caps how
  many a task may start and how deep they nest. The asking task reads the result with `child_task_result`; the router is
  told as for the user's own tasks.
- **Prefixes skip the router:** `@machine …` goes straight to that machine's current task in the thread (or starts
  one), `@machine/project …` picks the project, and `!` after the prefix asks for Bypass mode (the app confirms first).
- A **handoff** brief carries the user's instructions, the source task's final result and any branch, commit or file
  it mentions. Files are not copied: code moves through repositories both machines already pull.
- Tasks run with the machine's normal Claude Code setup (CLAUDE.md, memory, MCP servers, hooks), so their sessions
  also show up in Claude Code's own history there.

## Importing chats

The Import screen picks earlier chats of a project (Claude Code's from the CLI or VS Code, and Codex's) and imports them
into a new or existing thread. Each becomes a task at rest whose tab shows the earlier conversation, stored as its first
events, so nothing runs until the user sends a message. A Claude Code chat then continues as a fork. A Codex chat starts a
new Claude session that is given the conversation with that first message, because Switchboard runs only Claude; the task
keeps the Codex session id (`importedFrom`) so running Codex itself can be added later. Details: [notes/api.md](notes/api.md),
"Importing chats".

## Permissions

- **Auto** mode is the default: whatever Claude Code's auto mode does not approve itself becomes an approval card in
  the app and a push notification. Questions and plans come through the same way.
- **Bypass** is per task only, never a global default: it needs a confirmation, shows a badge, and is written to the
  audit log. A mode change applies from the next message.
- Every task start, mode change, approval decision, stop and handoff is recorded in the audit log with the machine and
  the source (the user, the router, a task, or a script).
- **Scripts are labelled, not stopped.** Anything that can reach the API with the owner's login can use all of it: a
  process on the hub calling 127.0.0.1, or one on any of the owner's devices calling the app address. The web app sends
  its own client header; a thread or task made without it is recorded as started by a script and listed apart in the
  app ("Started by a script"). That is a label, not a boundary (docs/notes/api.md, "Scripts and the client header").
  Tasks are told to use `start_task`, which asks the owner, instead.

## Shared files

The other way from Attachments: a task hands a file to the user with the `share_file` MCP tool (docs/notes/api.md,
"Shared files"). The file stays on its machine. The runner checks the path once when it is shared (real path inside the
project, the temp folder or the runner's share folder (`<dataDir>/share`, `~/.switchboard/share`: always allowed, for any project and the router), no secrets, regular file, at most 100 MB; a file in a shareable folder such as Downloads
needs the user's approval card first) and issues its own id for it; the coordinator keeps
a row with a separate unguessable link id and a 7-day expiry, and streams the bytes from the runner when the link is
opened, so nothing is stored on the hub. The link needs the Tailscale login like every other route. The task's transcript
gets a card with Open and Download (`SharedFileCard`). HTML and SVG open only under a sandbox CSP; unknown types only
download. This is the one place a path from the coordinator reaches a runner's file system (the allowlist rule for
projects and uploads still holds everywhere else), which is why the runner repeats the checks on every fetch and serves
only ids it issued. The router can share too (its `share_file`, no approval card: its own project, the temp folder or the share folder
only; the card appears in the router tab). A project's `.switchboard/uploads` can be shared. Open and Download hand the
address to the browser, which on the iOS home-screen app is Safari through the same `x-safari-https` hand-over as links in
chat (iOS 16 and earlier, or the setting off, fall back to the in-app browser sheet). The address carries no token: Safari
on a tailnet device has the same Tailscale login the app does.

## Attachments

Files and photos can go to the router or a task (the paperclip, paste or drop; at most 10 per message, 200 MB each).

- The browser shrinks a large photo (over 2048 px or 4 MB) to a 2048 px JPEG before upload.
- The coordinator keeps uploads per thread (`POST /api/uploads`) and deletes them with the thread; unsent uploads are
  swept after 24 hours.
- Small images (up to 5 MB) and PDFs (up to 20 MB) go to Claude inline as content blocks. Every attachment sent to a
  task is also saved in the project by its runner (`PUT /uploads`), at `<project>/.switchboard/uploads/<date>-<name>`;
  `.switchboard/` is added to `.git/info/exclude` so uploads never show in git. A note after the user's text lists the
  saved files, with a hint to use Grep or ranged reads on very long ones.
- The runner takes only a project name and reduces the file name to a safe base name, so no path from the network
  reaches the file system.
- The router has no project, so nothing is saved for it; it gets upload ids it can pass on to `start_task` or
  `message_task`.
- In the web app a chip (or a link to an upload in a reply) opens the file viewer over the app, never the file itself:
  in the iOS home-screen app, going to a file would leave no way back. Images show in the viewer, other files as a card;
  Open in Safari, Share and Download take the file out. The file's address needs only the Tailscale login, which
  `tailscale serve` adds for any app on the device, so Safari opens it as the app does, with no token in the URL.

## Failure handling

| Failure | Behaviour |
|---|---|
| A machine asleep or off | It shows offline. Work for it is refused, or held until it returns (held tasks expire after a day). |
| The link drops mid-task | Claude keeps running. The coordinator reconnects and attaches from the last seq; a pending approval is sent again and de-duplicated. |
| A machine reboots mid-task | The task becomes Interrupted, with Resume (`--resume <session>`). |
| The coordinator restarts | State reloads from SQLite and it re-attaches to every live task. Routers resume on the next message. |
| The client is offline | A banner, then catch-up from the last seq. Approvals live on the server and decisions are idempotent. |
| Claude fails or is not signed in | The task fails with the tail of its error output, or the machine shows Needs login; a push is sent. |
| A usage limit is hit | The task shows Paused until the reset time, and a push is sent. |
| A runaway task | Stop interrupts, then ends the process. A later message resumes the same session. |
| An idle task | The process stops after a while with nothing to do; the next message resumes it quietly. |

## The web app

React 19 and Vite. The "Workbench" layout treats a thread as a workspace whose tabs are its router and its tasks, with a
thread/task tree, a status bar and a command palette on larger screens, and a stack of screens on a phone. Pure logic
lives in `packages/web/src/*.ts`, each module tested in `packages/web/test/`. A service worker precaches the app, so it
opens offline and as a home-screen app.

The optional companion (a small animated character in the sidebar on desktop-sized windows) is loaded lazily with
three.js, never on phones, and only when a model is installed: see the README, "The companion".
