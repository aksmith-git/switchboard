# Switchboard client API

The contract between the coordinator and its clients: the web app (plan 4), the router's MCP tools (plan 3) and any
later client. Types are in `packages/protocol/src/client.ts`; request bodies are validated with the zod schemas there.

## Access

The coordinator listens on `127.0.0.1:7700` on the Mac. `tailscale serve` publishes it to the tailnet over HTTPS and
adds the `Tailscale-User-Login` header. Every request, including the `/ws` upgrade, needs that header with a login in
`allowedLogins` (compared case-insensitively):

- no header: `401 not_signed_in`
- a login not in the list: `403 forbidden`

The exceptions are `/mcp` and `/mcp/task`, which router and task sessions call directly (below). They need no login
header, only their own token.

**What the login check does not stop.** `tailscale serve` sets the header for requests from the tailnet, but the
coordinator cannot tell those from a process on the hub itself that calls `127.0.0.1:7700` and sets the header on its
own. And a process on any of the owner's devices (the PC included) that calls the app address gets the owner's login from
`tailscale serve`, like the app does. So a script, or a Claude task running one, can use the whole API as the owner.

### Scripts and the client header

The web app (and the installed app, which is the same page) sends `X-Switchboard-Client: web` (`CLIENT_HEADER`,
`WEB_CLIENT` in `client.ts`) on every request. A call without it is taken to come from a **script**:

- `POST /api/threads` makes a thread with `startedBy: "script"` (`ThreadInfo.startedBy`, absent for the user's threads).
  The app lists such threads apart, under **Started by a script**, never among the user's own. With `reuseEmpty`, a
  script reuses only an empty thread a script made. `PATCH /api/threads/:id` with `startedBy: "user"` keeps one as the
  user's own thread; only the web app may send it (`403 forbidden` otherwise).
- A task it starts (`POST /api/threads/:id/tasks`, an `@machine` message, `POST /api/import`,
  `POST /api/sessions/:id/continue`) has `source: "script"`, and so has its `task_created` event; a message it sends to a
  task is a `user_message` with `source: "script"`, and a thread message it posts has `source: "script"`. A mode change,
  stop, resume or approval decision it makes is recorded in the audit log with source `script`.
- A message it posts to the router reaches the router with a note that it came from a script, not from the owner, and
  the router's notices about a script's task say a script started it.

**This is a label, not a security boundary.** Any process that can reach the API can send the header too. It is there
so that work a script or a task started through the API is not mistaken for the owner's own, and so that well-behaved
tasks (which are told to use `start_task` instead, below) stand out when they do not. The smoke scripts stand in for the
app against their own coordinator, so they send the header; `npm run test:live:deploy` does not, so its "Deploy check"
thread is listed under Started by a script.

## The web app

The coordinator also serves the built web app (`npm run build:web` writes `packages/web/dist`), behind the same login
check. `webDir` in the coordinator config points at another build; by default it is `packages/web/dist` when that has
an `index.html`, and with no build the coordinator logs a warning and serves only the API.

- Files under `/assets/` have hashed names: `Cache-Control: public, max-age=31536000, immutable`.
- Everything else (`index.html`, `sw.js`, the manifest, icons): `Cache-Control: no-cache`.
- A `GET` that accepts `text/html` for any other path outside `/api`, `/ws` and `/mcp` gets `index.html`, so the
  app's routes (`/threads/:id`, `/tasks/:id`, `/sessions`, `/usage`, `/settings`) load directly. Any other unknown path
  is a JSON `404 not_found`.

## Errors

Every error is `{ "error": { "code": "...", "message": "..." } }`, with these codes:

| Status | Code | When |
|---|---|---|
| 400 | `bad_request` | The body or query failed validation (unknown fields included), or the request makes no sense (retrying an event that is not a blocked action, allowing a question without an answer, `always` for an approval with no suggestion "Always" can send) |
| 400 | `unknown_machine` / `unknown_project` | No such machine in the config, or no such project on that machine |
| 401 | `not_signed_in` | No `Tailscale-User-Login` header |
| 403 | `forbidden` | The login is not allowed |
| 404 | `not_found` | No such thread, task, approval, upload or route (a malformed id is also a 404); an attachment that is not this thread's |
| 409 | `offline` | The task's machine is offline (or the task's process is unreachable); deleting a thread with a process on an offline machine; attachments for a machine that is offline, even with `ifOffline: "hold"` |
| 409 | `conflict` | The task cannot take this now (it is still starting, or still queued); deleting a busy thread without `?stop=1`, or one whose task is still starting after 30 s; attachments for a machine whose runner cannot save files yet ("update the runner on the <machine> to send files") |
| 409 | `deleting` | The thread is being deleted: a second delete, or a message, new task, task message, resume or continued session into it. Also a task being deleted: a second delete, a message or a resume |
| 413 | `too_large` | An upload over 200 MB (the part already written is deleted) |
| 500 | `internal` | A bug; the coordinator logs it |
| 502 | `runner_failed` | The runner could not save an attachment in the project (a full disk, a missing folder). The message is not sent |

## Endpoints

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/machines` | | `MachineStatus[]` |
| `POST /api/open-url` | `{ url }` (http or https, ≤ 2048 characters, no spaces, quotes, `<>` or backslashes) | `{ machine }`: the runner on the machine this browser is on opened `url` in its default browser (the browser's tailnet address, from `X-Forwarded-For`, matched to a runner's URL through `tailscale whois`). 404 `unknown_machine`: no runner on this browser's machine; 409 `offline` / `conflict` (runner too old for `open-url`); 502 `runner_failed`. Only the app installed on a Windows PC uses it, and opens the link itself on any error |
| `GET /api/projects` | | `ProjectInfo[]`: project name and the machines that have it |
| `GET /api/threads` | | `ThreadInfo[]`, most recently active first |
| `POST /api/threads` | `{ title?, reuseEmpty?: true }` | `201 ThreadInfo`. With `reuseEmpty`, the newest thread still called "New thread" that is not archived and has no events (no messages) and no tasks is answered instead with `200` (renamed to `title` if one is given). Every client gets a live `thread` message |
| `GET /api/threads/:id` | | `{ thread: ThreadInfo, tasks: TaskInfo[] }` |
| `PATCH /api/threads/:id` | any of `{ title, pinned, group, archived, workStatus, nextStep, reviewOn, taskModel, taskEffort }`, at least one (below) | `ThreadInfo`. Every client also gets a live `thread` message. `updatedAt` is unchanged, so the thread list does not reorder |
| `DELETE /api/threads/:id?stop=1` | | `204`. Removes the thread (below). `stop` is `0` or `1` |
| `POST /api/threads/bulk` | `{ action: "archive" \| "unarchive" \| "delete", ids: string[], stop?: boolean }` | `BulkThreadsResult`: `{ done: string[], skipped: { id, reason }[] }` (below) |
| `POST /api/thread-groups/rename` | `{ from, to }`: group names (1–60 characters once trimmed); `to` null ungroups (and deletes the group) | `ThreadInfo[]`: the threads it changed (each also sent as a live `thread`); `[]` when no thread is in `from` |
| `GET /api/thread-groups` | | `GroupInfo[]` (`{ name, position }`): the user's groups in order, empty ones too |
| `POST /api/thread-groups/create` | `{ name }` | `GroupInfo[]`. Nothing happens when the group exists; a new group goes last. Live `groups` |
| `POST /api/thread-groups/delete` | `{ name }` | `ThreadInfo[]`: the threads it changed. The group goes; its threads stay, ungrouped (and `rename` with `to: null` does the same) |
| `POST /api/thread-groups/order` | `{ names: string[] }` (1–500) | `GroupInfo[]`. The named groups go first in this order (names that are not groups are skipped); the others follow in their order. Live `groups` |
| `POST /api/threads/order` | `{ ids: string[] }` (1–500) | `ThreadInfo[]`: the threads it set. Each gets `position` 1, 2, 3… in this order (ids that are not threads are skipped); `updatedAt` is unchanged. Send the whole list you reordered (pinned, one group, or the ungrouped threads) |
| `GET /api/threads/:id/events?after=0&limit=500` | | `{ events: ThreadEvent[], lastSeq }` |
| `POST /api/threads/:id/tasks` | `{ agent?: "claude" \| "codex", machine, project, prompt, title?, mode?: "auto" \| "bypass", model?, effort?, ifOffline?: "refuse" \| "hold", attachments? }` | `201 TaskInfo`. Without `model` or `effort`, the defaults apply (below). `attachments`: see Attachments. `agent: "codex"` runs it with GPT through the Codex CLI on that machine (GPT tasks, below); `TaskInfo.agent` is then `"codex"` (absent for Claude). A machine whose runner is too old for it is refused with 400 |
| `POST /api/threads/:id/messages` | `{ text, ifOffline?: "refuse" \| "hold", project?, attachments?, agent?: "claude" \| "codex" }` | `MessageResult`: `{ target: "router" }` or `{ target: "task", task }` (below). `agent`, only for a message to a machine (else 400): the thread's latest task there on that AI takes it, or a new task on that AI starts; without it, the latest task whatever its AI (GPT tasks, below) |
| `POST /api/uploads?thread=<id>&name=<name>` | The file, raw, with its `content-type` | `201 UploadInfo`: `{ id, name, mime, size, kind }` (see Attachments) |
| `GET /api/uploads/:id?download=1` | | The file (see Attachments); `HEAD` answers its headers alone |
| `GET /api/files/:id?download=1` | | A file a task shared (see Shared files); `HEAD` answers its headers alone |
| `POST /api/threads/:id/router/stop` | | `ThreadInfo`. Interrupts the router's turn and drops its queued messages |
| `GET /api/sessions?machine&project` | | `SessionInfo[]`, newest first; `openElsewhere` when the file changed in the last 2 minutes |
| `GET /api/sessions/:id?machine&project&limit=50&agent=claude` | | `SessionMessage[]`: the last messages, for a preview. `agent=codex` reads a Codex session (see Importing chats) |
| `POST /api/sessions/:id/continue` | `{ machine, project, fork?: true, prompt?, threadId?, mode?, model?, effort? }` | `201 TaskInfo`. Without `threadId`, a new thread named after the session. Without `prompt`, the task waits `asleep` and the first message starts it |
| `GET /api/import/sessions?machine&project&limit=300` | | `SessionInfo[]`: Claude Code and Codex sessions, newest first, each with `agent` and `origin` (see Importing chats) |
| `POST /api/import` | `{ machine, project, sessions: [{ sessionId, agent?: "claude" \| "codex" }] (1–20), threadId?, mode?, model?, effort? }` | `201 ImportResult`: `{ threadId, tasks: TaskInfo[] }`, one resting task per session, in order (see Importing chats) |
| `GET /api/tasks` | | `TaskInfo[]`: every task in every thread, newest first (by `createdAt`), at most 1000 |
| `GET /api/tasks/:id` | | `TaskInfo` |
| `GET /api/tasks/:id/events?after=0&limit=500` | | `{ events: TaskEvent[], lastSeq }` |
| `POST /api/tasks/:id/messages` | `{ text, attachments? }` | `TaskInfo`. Sent to the live process, or resumes the session first |
| `POST /api/tasks/:id/stop` | | `TaskInfo` (state `stopped`). Interrupt, then end the process |
| `DELETE /api/tasks/:id?stop=1` | | `204`. Removes one task from its thread (below). `stop` is `0` or `1` |
| `POST /api/tasks/:id/mode` | `{ mode }` | `TaskInfo`. Applies from the next message |
| `POST /api/tasks/:id/model` | `{ model }`: an alias or full name, or null for Claude's default | `TaskInfo`. A live process (working, waiting, idle, paused) switches at once with Claude's `set_model`, and Claude's "Set model to …" echo shows as a `notice`. Otherwise it is stored for the next start, with a `notice` saying so. `409 conflict` while the task is starting |
| `POST /api/tasks/:id/effort` | `{ effort }`: `low \| medium \| high \| xhigh \| max`, or null for Claude's default | `TaskInfo`. Stored for the task's next process (a live process keeps its effort), with a `notice` saying so |
| `PATCH /api/tasks/:id` | `{ title }`: 1–200 characters once trimmed | `TaskInfo` with the new title; every client gets a live `task` message |
| `POST /api/tasks/:id/resume` | `{ prompt? }` | `TaskInfo`. Resumes a resting task's session |
| `POST /api/tasks/:id/retry-blocked` | `{ seq }` | `TaskInfo`. Asks Claude to retry the `auto_blocked` event at `seq` |
| `GET /api/tasks/:id/commands` | | `CommandList`: `{ commands: SlashCommand[], source: "session" \| "cache" \| "none" }` (below) |
| `GET /api/commands?machine&project` | | `CommandList`: the machine and project's cached list (`source` `cache`, or `none` and `[]`) |
| `GET /api/approvals?state=pending` | | `ApprovalInfo[]` (`state` optional) |
| `POST /api/approvals/:id` | `{ decision: "allow" \| "deny" \| "always", note?, answers? }` | `ApprovalInfo`. Idempotent: the first decision stands. `always` needs a suggestion it can send (below) |
| `GET /api/usage` | | `UsageInfo[]`, one per machine with a reading (each machine can be on its own Claude account): `{ machine, limits: [{ limit, label, percent, resetsAt, status }], readAt }`; `machine` is null only for a reading saved before readings were per machine |
| `GET /api/ping` | | `{ serverTime }`: for the status bar's round trip |
| `GET /api/stats` | | `CoordinatorStats`: `{ costToday, costWeek, turnsToday, running, queued, waiting }` (below) |
| `GET /api/settings` | | `Settings`: `{ usageAlerts, notifyTurnDone, taskModel, taskEffort, routerModel, routerEffort, routerMachine, autoArchiveDays, quietWhileOnDesktop, updateCheck }` (`routerMachine`: the default router machine or null; 400 `unknown_machine` for a name that is not a machine) (below; `quietWhileOnDesktop`: Push and presence) |
| `PUT /api/settings` | any of the fields | the settings after the change |
| `GET /api/update` | | `UpdateInfo`: `{ enabled, current, latest, available, releaseUrl, upgradeUrl, checkedAt, machinesBehind }`, the update notice. While `updateCheck` is on, the coordinator asks GitHub for the latest release at most once a day (an hour after a failure), anonymously; `latest` is null until a check succeeds or while it is off. `releaseUrl` and `upgradeUrl` always point at Switchboard's own GitHub repository. Nothing is ever installed |
| `GET /api/push/key` | | `{ publicKey }` (null when push is not set up) |
| `POST /api/push/subscribe` | `PushSubscription.toJSON()` | `204` |
| `POST /api/push/unsubscribe` | `{ endpoint }` | `204` |
| `WS /ws` | | Live messages (below) |

## Thread messages

`POST /api/threads/:id/messages` is how the user talks in a thread. The first message names a thread still called
"New thread": at once with the message's start (60 characters, without its `@pc` prefix), then, in the background, with a
short title (3–6 words) that a small model makes from the message (the coordinator config's `titleModel`, default
`haiku`; null turns it off). A runner whose hello lists the `title` feature asks Claude for it (one turn with no tools,
MCP servers or settings sources, so only the message text is sent; packages/runner/src/titles.ts). Every client then
gets a live `thread` message. Nothing changes when the thread was renamed in the meantime, when no runner that can
name is online, or when Claude fails: the first title stays. Later messages never rename the thread.

- **`@pc …` / `@mac …`** (any configured machine name) skips the router. It goes to the thread's latest task on that
  machine (resuming it if needed), unless that task expired. With no such task, a new task starts there in the project
  of the thread's latest task that the machine also has, or the machine's only project. When neither settles it, the
  router is asked to pick the project and may start the task on that machine only.
- **`@pc! …`** is the same in Bypass mode: an existing task switches to Bypass, a new one starts in it. The client asks
  for confirmation before sending.
- **`@pc/<project> …`** (and **`@pc!/<project> …`**) names the project, lower-cased. So does the body's `project` (with
  `@pc` in the text, or without: then the one machine that has the project is meant). The message goes to the thread's
  latest task in that project on that machine (unless it expired), or starts a task there. The `user_message` thread
  event carries `project`. Refused before anything is recorded:
  - `400 unknown_project`: the machine has no such project, no machine has it, or `<project>` cannot be a project name;
  - `400 bad_request`: a body `project` on several machines with no `@machine`, or one that differs from `@pc/<project>`.
- **Anything else** goes to the thread's router. The answer is `{ target: "router" }` at once; the router's replies
  arrive as `router_text` thread events.

**Claude accounts.** `MachineStatus` carries `account` (the account the machine's runner really uses: `credential` login, token, none or unknown; email, organisation and plan when Claude says them) and `canManageAccount`. `POST /api/machines/:name/account/login` `{ email?, sso? }` starts `claude auth login` on the machine and answers `{ url }`; `POST .../code` `{ code }` finishes it and answers the machine's status (409 when Claude refuses the code; the sign-in is then over); `POST .../cancel`; `POST .../logout` answers the machine's status. A successful sign-in also stops the runner giving Claude its long-lived Keychain token, which would otherwise override the sign-in.

**Where a router runs.** The default machine (Settings `routerMachine`) while it is online, signed in and not at its usage limit (session or weekly); else the first machine that is. A router that is asleep starts where this says; an idle one on a fallback machine is ended when the default is usable again (nothing queued, so no turn is cut short); a turn that fails because Claude is signed out or at its limit goes to another usable machine once. A router that changes machine starts a new Claude session, is handed a summary of the thread, and the thread shows a notice.

**The router** is one Claude Code session per thread, hosted by the router machine's runner (the Mac). It starts on
the first message, takes one message at a time (others wait in its queue: `routerQueued`), stops after
`idleStopMinutes` without messages and resumes its session on the next one. `ThreadInfo.routerState` is `none`,
`starting`, `working`, `idle`, `asleep` or `failed` (`routerDetail` says why); a message to a failed router starts it
again. When a task the router started finishes a turn, needs the user, fails, is interrupted, pauses or expires, the
router gets a `[Switchboard] …` message about it, with the result. So it does for a task the user started directly
with `@machine`; while the router is not running, those notices are held (the newest 10, not counted in
`routerQueued`, never starting the router) and go with the router's next message, in the same turn.

**Limits the router obeys:** at most `maxAutoHandoffs` task starts, handoffs or resumed sessions per message from
the user; Bypass only for a message that came with `!`; a task for an `@pc` message only on that machine.

## Attachments (plan 9)

Files and photos for the Router and tasks. Design: docs/architecture.md, "Attachments". A file is uploaded
first, then sent by id with a message.

**Upload:** `POST /api/uploads?thread=<id>&name=<name>`. The body is the file itself, not JSON, and its `content-type`
(without parameters, lower-cased) becomes the upload's `mime`; with none it is `application/octet-stream`. This route
has its own 200 MB limit; every other route keeps the 1 MB body limit. The coordinator writes the file under its data
folder and answers `201 UploadInfo`:

```json
{ "id": "up_8f3a0c1d2e4b5a69", "name": "server.log", "mime": "text/plain", "size": 49152, "kind": "saved" }
```

- `id`: `up_` and 16 lowercase hex digits.
- `name`: the query's name, trimmed, at most 200 characters (`file` when nothing is left).
- `kind`: `inline` for an image (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) of at most 5 MB or a PDF of at
  most 20 MB; `saved` for anything else. An inline file goes to Claude as a content block and is saved as well.
- Errors: `400 bad_request` for a missing `thread` or `name`, a name over 200 characters or any other query field;
  `404 not_found` for an unknown thread; `413 too_large` over 200 MB.

**The file:** `GET /api/uploads/:id` answers the file with its `mime` as `content-type`, `content-length`, and
`x-content-type-options: nosniff`. `content-disposition` is `inline` for PNG, JPEG, GIF, WebP and PDF, so the browser
shows them, and `attachment` for anything else (SVG and HTML included, which could run script), with the name as
`filename*=UTF-8''…` (RFC 5987). With `?download=1` (the viewer's Download) it is `attachment` for every type; any
other query is `400 bad_request`. `HEAD` answers the same headers without the file (the viewer reads the name, type
and size of an upload a reply links to). An unknown or malformed id is `404 not_found`.

**Sending:** the three message bodies (`POST /api/threads/:id/messages`, `POST /api/tasks/:id/messages` and
`POST /api/threads/:id/tasks`) take `attachments`: at most 10 upload ids, each listed once.

- Each id must be an upload of the same thread: otherwise `404 not_found` (a repeat is `400 bad_request`).
- With attachments, `text` (or `prompt`) may be empty, and `@pc` alone is a message.
- For a task, the coordinator first copies every file into the project through the task's runner, then sends the
  message. If any copy fails, the message is not sent: `502 runner_failed`. Files already copied stay in the project.
  Files need the machine online (`409 offline`, even with `ifOffline: "hold"`) and a runner that lists the `uploads`
  feature in its hello (`409 conflict` otherwise).
- Claude gets the inline files as image or document blocks before the text, then the text with a note listing every
  file (docs/notes/claude-cli.md, "Content blocks in a user message"). A task's note gives each file's path in the
  project, its size and, for text, its lines, with a hint to use Grep or Read with offset and limit when a text file
  has over 2,000 lines or 256 KB. The router's note gives each file's name, size, type and id instead: nothing is
  saved for the router. A router on a runner without the `uploads` feature gets no blocks (its link takes at most
  2 MB): the note marks nothing "attached above" and says the photos and PDFs were left out.
- Inline files total at most 20 MB per message (`INLINE_MESSAGE_MAX`). An inline file that would take the message past
  that is only saved (`kind` `saved` in the event), so one message's line fits on the runner link.
- Router: `start_task` and `message_task` take `attachments` too (below). A task the router starts with them gets them
  exactly as if the user had attached them in the task tab.

**Events:** a `user_message` event with files has `attachments`:

- a thread's: `UploadInfo[]` (`{ id, name, mime, size, kind }`);
- a task's: `AttachmentRecord[]`, which adds `path` (where the project has the file, such as
  `.switchboard/uploads/2026-12-09-server.log`) and `lines` (the line count, or null when the file is not text).

The web app shows them as chips that open the file viewer, which loads `GET /api/uploads/:id`.

**Cleanup:** an upload is marked sent once a message carrying it reaches Claude. Uploads never sent are deleted after
24 hours (the sweep runs hourly). Deleting a thread deletes its uploads.

**On the runner:** `PUT /uploads?project=<name>&name=<name>` (the runner's own HTTP server, behind its token and the
Tailscale caller check) writes the body to `<project>/.switchboard/uploads/<yyyy-mm-dd>-<name>`, numbering a name
already taken (` (2)`, ` (3)` …). It answers `{ path, size, lines }`. In a git repository it adds `.switchboard/` to
`.git/info/exclude`. The name is cut to a safe base name; a name with nothing safe left is `400`, an unknown project
`404`. The runner link's WebSocket limit was raised for the content blocks: `LINK_MAX_PAYLOAD` in
packages/protocol/src/runner.ts (docs/notes/claude-cli.md).

## Importing chats

The Import screen (`/import`) brings earlier chats into Switchboard: Claude Code sessions (the CLI, VS Code, or
Switchboard's own) and Codex sessions (OpenAI's Codex CLI, VS Code extension or desktop app) of a project on a machine.

- **The list.** `GET /api/import/sessions` gives the project's sessions of both kinds, newest first (at most `limit`,
  default 300). `SessionInfo.agent` is `"claude"` or `"codex"`; `origin` is where it was made: `"cli"`, `"vscode"`,
  `"app"` (a desktop app) or `"sdk"` (Claude's `-p`/SDK, as Switchboard's tasks run; Codex `exec`), or null when the
  file does not say. Claude Code's comes from the `entrypoint` its lines carry; Codex's from its session's
  `originator` and `source`. A Codex session belongs to a project when its working folder is the project's folder or
  inside it. `GET /api/sessions` (Recent sessions) and the router's `list_sessions` stay Claude Code only.
- **Importing** (`POST /api/import`) reads every session first (its last `IMPORT_MESSAGES` = 500 messages: what the user
  typed and the replies' text, not tool calls), so one that cannot be read makes nothing. Then each becomes a task in
  `threadId`, or in a new thread named after the session ("Imported chats" for several), in state `asleep`: no process
  runs, so no usage is spent, until the user sends a message. Its event log starts with a `notice` ("Imported from Codex
  in VS Code: 12 messages."), the messages as `user_message` and `assistant_text` events with `imported: true` and
  `sentAt` (when they were sent in the original session), and a closing `notice`. `TaskInfo.importedFrom` is
  `{ agent, sessionId, origin, messages }`.
- **A Claude Code session** continues as a fork (`--resume <id> --fork-session` on the first message), so the original
  is never changed. There is no in-place import; Recent sessions keeps Resume for that.
- **A Codex session** becomes a new Claude session: the first message the user sends goes to Claude after the
  conversation (newest messages first, at most 200,000 characters, in an `<imported_codex_conversation>` block with a
  short note that Codex's tool calls are not included). Later messages go alone. Switchboard cannot run Codex itself;
  `importedFrom` keeps the Codex session id for when it can.
- The session files are only read, never written, moved or deleted. Each message is cut at 20,000 characters, a line
  over 16 MB or one that is not JSON is skipped, and files are streamed, so a very large session is safe to import.
- **Errors:** an unknown session `404`; more than 20 sessions, an empty list or an unknown field `400`; a runner from
  before this feature (it lacks the `import-sessions` feature) lists its Claude Code sessions only and answers a Codex
  import or preview with `409 conflict` ("the runner is too old …").

## Threads: pin, group, archive, delete (plan 7)

`ThreadInfo` has `pinned` (boolean), `group` (string or null), `position` (number or null: the thread's place in its own list, for
manual order; null until the user places it, and again when it moves to another group or is pinned or unpinned), `archivedAt` (time or null), and the defaults for its new
tasks, `taskModel` and `taskEffort` (null: none). It also has the user's own word on the work, `workStatus`, with a parked
thread's note in `nextStep` and `reviewOn` (below).

- **`PATCH /api/threads/:id`** is strict and needs at least one field: `title` (1–200 once trimmed), `pinned`, `group`
  (1–60 once trimmed, or null), `archived` (true archives and keeps an earlier archive time; false unarchives),
  `taskModel` (alias or full name, or null), `taskEffort` (`low | medium | high | xhigh | max`, or null). Archiving
  stops nothing. Unarchiving records the time in the thread's `unarchived_at` column (not in `ThreadInfo`), for
  auto-archive.
- **Work status** (issue #11): `workStatus` is `active` (the default), `parked` or `done`. Only the user sets it, with
  `PATCH /api/threads/:id`; it stops and starts nothing, and messages, tasks and archiving never change it. A parked
  thread has a note: `nextStep` (what to do first when picking it up again, 1–500 characters once trimmed) and
  `reviewOn` (the day to look at it again, `YYYY-MM-DD` in the user's own calendar, or null). Parking needs
  `nextStep` in the same request, unless the thread is already parked; while it is parked, `nextStep` and `reviewOn`
  can be changed by themselves (`reviewOn: null` clears the day). Setting `active` or `done` clears both. `400
  bad_request` for parking without a next step, and for `nextStep` or a `reviewOn` day on a thread that is not (and
  is not becoming) parked. Both are null in `ThreadInfo` unless the thread is parked.
- **An archived thread comes back** (`archivedAt` null, `unarchived_at` now, a live `thread` message) when the user posts
  a message to it, or when one of its tasks starts waiting for him.
- **`DELETE /api/threads/:id`** is refused with `409 conflict` while any of its tasks is starting, working or waiting,
  or its router is starting or working, and with `409 deleting` while the thread is already being deleted. With
  `?stop=1` they are stopped first. From the start of the delete, messages, new tasks (the router's `start_task`
  included), task messages, resumes and continued sessions into the thread get `409 deleting`, and its queued tasks do
  not start. The checks that can fail come first, before anything is ended: a task still starting is waited for (up to
  30 s, else `409 conflict`), and `409 offline` when one of its processes is on a machine that is offline. Then the
  router is ended, queued and held tasks are just stopped, and live processes are ended. If anything fails after that,
  the thread stays as it was: its router takes messages again with the queue it had (an ended router process starts
  again, resuming its session, with the next message). Then the thread, its router, its tasks, their events and
  approvals are removed (Claude's session files on the machines stay; the cost ledger keeps the turns), the audit log
  records `thread_delete`, and every client gets `{ kind: "thread_deleted", threadId }`. A spawn that answers after its
  task is gone is ended at once.
- **Auto-archive:** when the coordinator starts and then hourly, with the Settings' `autoArchiveDays` (0 = off, 7, 14 or
  30): threads not archived, not pinned, not parked, with no activity (`updatedAt`) for that many days and not unarchived
  (`unarchived_at`) in that time, no task queued, held, starting, working, waiting or paused, and a router that is not
  starting or working and has nothing queued.
- **A client that missed `thread_deleted`** (it was offline) drops the thread on its next refresh: it is not in
  `GET /api/threads`, and its event pages answer `404`.

## Deleting one task

`DELETE /api/tasks/:id` removes one task from its thread (the task's ⋯ menu, "Delete task…"); the thread and its other
tasks stay.

- **Refused** with `409 conflict` while the task is starting, working or waiting, unless `?stop=1`: then it is stopped
  first (a task still starting is waited for, up to 30 s, else `409 conflict`). `409 offline` when it has a process
  on a machine that is offline (a resting task goes anyway). `409 deleting` while the task or its thread is being
  deleted. Anything else in the query is `400`. A refused delete leaves the task as it was.
- **While it is being deleted** its messages and resumes (from the user, an `@pc` message or the router's
  `message_task`) get `409 deleting`, it never starts, and stopping it tells neither the router nor the phone.
- **Then** a queued or held task just stops and a live process (idle ones too) is ended; the task, its events,
  approvals and command list are removed (Claude's session file stays on the machine; the cost ledger keeps its turns),
  the audit log records `task_delete`, and the thread gets a `task_deleted` event (`taskId`, `title`), which every
  client hears live as a `thread_event` and drops the task. The thread's earlier `task_created` and `task_state`
  events stay, so its log keeps `seq` without gaps; the router tab shows the task's row struck out.
- **The router's tools** no longer see it: `list_tasks` leaves it out, and `task_status`, `task_result`,
  `message_task`, `stop_task`, `rename_task` and `handoff` answer that there is no such task in the thread.
- **A client that missed it** drops the task when it reads the thread's `task_deleted` (opening the thread), when the
  task's own pages answer `404`, or when `GET /api/tasks` leaves out a task older than its newest one.

## Bulk thread actions (plan 8)

`POST /api/threads/bulk` archives, unarchives or deletes many threads in one request.

- **The body** is strict: `action`, `ids` (at most 500 strings of 1–100 characters; `[]` is fine) and, for delete,
  `stop`. Anything else is `400 bad_request`, and then nothing is done.
- **Each id** is handled in order, once (a repeat counts once). It ends up in `done`, or in `skipped` with a reason:
  - `not_found`: no such thread (a malformed id included);
  - `deleting`: the thread is being deleted;
  - `busy` (delete only): without `stop`, a task is starting, working or waiting, or the router is starting or
    working; with `stop`, a task was still starting after 30 s;
  - `offline` (delete only): the thread has a process on a machine that is offline, or a machine went away part way.
- **Archive and unarchive** work as `PATCH … { archived }` does: they stop nothing, archiving again keeps the first
  time, and unarchiving records `unarchived_at`. A thread already in the asked-for state is in `done`, with no live
  message; every thread that changed gets a live `thread`.
- **Delete** runs the threads one at a time through `DELETE /api/threads/:id` (`?stop=1` when `stop` is true), with
  its checks, its rollback (a thread whose delete fails part way is left as it was, its router taking messages again),
  its audit `thread_delete` and its live `thread_deleted`. A refused thread is skipped and the rest go on.
- `done` and `skipped` keep the request's order. Every client hears of each change through the usual live messages.

## Slash commands (plan 8)

Claude Code runs a slash command sent as a task message (`/context`, `/compact`, `/cost`, a skill, a custom command):
its output arrives as normal `assistant_text`, then a `turn_done` that costs 0. The coordinator keeps the command lists
so clients can offer them.

- **`SlashCommand`** is `{ name, description, argumentHint }` (the name without its slash; `""` when Claude gave no
  text). Claude's other fields (`aliases`, `builtin`, `descriptionEnding`) are dropped. At most 1000 per list; names
  over 200, descriptions over 1000 and hints over 300 characters are cut.
- **Where lists come from.** Each task's Claude output: its `system/commands_changed` (the full list; it follows the
  first `system/init` of each process), and until that arrives the names in `system/init`'s `slash_commands`. Init's
  names never replace a full list, so later turns and resumed processes keep the descriptions. Router sessions'
  lists are ignored: the router has no tools, so its list would not be a project's.
- **Saved** in the database (schema version 5): each task's list (removed with its thread), and the latest list per
  machine and project, which any task's list replaces (init's names only replace names, or fill an empty cache).
- **`GET /api/tasks/:id/commands`**: the task's own list, `source: "session"` (init names are filled in with the
  descriptions and hints of the same names in the cache); else its machine and project's cache, `source: "cache"`, so
  a task with no process yet still has a list; else `{ commands: [], source: "none" }`. `404 not_found` for no such
  task.
- **`GET /api/commands?machine=&project=`**: the cache, `source: "cache"`, or `{ commands: [], source: "none" }`.
  `400 unknown_machine` for a machine not in the config; `400 unknown_project` for a project the machine does not have
  and that has no cached list; `400 bad_request` for a missing or unknown query field.
- **`TaskInfo.commandsVersion`** starts at 0 and goes up by one each time the task's own list changes (a live `task`
  message carries it); refetch the task's list then. An equal list reported again changes nothing.
- **`/compact`**: while Claude reports `system/status` `compacting`, the task gets a `notice` "Compacting…", and when its
  next status says otherwise a `notice` "Compacted"; then the command's text and its `turn_done`.

## Model and effort (plan 7)

`TaskInfo` has `model` and `effort` (null: Claude's default). A new task's are resolved when it is created, in this order:
the request's own (`model`, `effort`; `start_task`'s), then its thread's `taskModel` / `taskEffort`, then the Settings'
`taskModel` / `taskEffort`, then the coordinator config's `defaultModel` (model only), then Claude's default. The runner
passes `--model` and `--effort`. The router's own process uses the Settings' `routerModel` and `routerEffort` (then the
config's `router.model`) from its next start.

## Machines and stats (plan 7)

`MachineStatus` has `projectDetails`: `{ name, path, root }` per project, where `root` is the tag of the runner's
`projectRoots` entry it was found under, or null for a project listed in the runner config (`projects` keeps the plain
names). A runner with `projectRoots` names every direct subfolder of each root by its slug (lower case, runs of other
characters as `-`, at most 64): a taken slug becomes `<slug>-<tag>`, then `<slug>-<tag>-2`, … Folders starting with `_` or
`.` are skipped, and listed projects win. It rescans at most every 30 s (when it answers health or starts a task). Every
found folder's name is kept in `project-names.json` in the runner's data folder (`dataDir`, else `~/.switchboard`) and
read back at start: a name stays with its folder for good, across restarts and while the folder is gone, and a folder
found later never takes it (it gets `<slug>-<tag>` instead).

`MachineStatus.stats` is null while the machine is not online, else `{ cpu, memUsed, memTotal, uptime, slots, busy }`: CPU
percent of all cores since the runner's previous health answer (null before it has two samples), memory in bytes, the
machine's uptime in seconds, `slots` = the coordinator's `maxTasksPerMachine`, and `busy` = the machine's tasks starting,
working or waiting (those holding a slot).

`GET /api/stats`: `costToday` and `costWeek` sum the cost of task turns since the coordinator's local midnight and since
Monday's; `turnsToday` counts today's; `running` (starting or working), `queued` (queued or held) and `waiting` count the
tasks now. Router turns are not included. Turns and costs come from the cost ledger (the `turn_costs` table, schema
version 4): one row per finished task turn (`at`, `task_id`, `cost_usd`) written with its `turn_done` event, with no
foreign key, so deleting a thread keeps what it spent. The upgrade to version 4 fills it from the `turn_done` events
already stored.

## The router's MCP server (`/mcp`)

Router sessions reach the Switchboard tools at `POST /mcp` with `Authorization: Bearer <token>`. The token is made for
each router process and only its sha256 is stored; it names the thread. Other methods get `405`, a missing or unknown
token `401`. It is MCP over Streamable HTTP with plain JSON answers: no sessions and no event stream.

| Tool | Arguments | Does |
|---|---|---|
| `list_machines` | | State, OS, running tasks and projects per machine |
| `list_projects` | `machine?` | Projects per machine, or on one machine |
| `start_task` | `machine, project, prompt, title?, mode?, model?, effort?, attachments?` | Starts a task in this thread; returns its summary (with its model and effort) at once. Without `model` or `effort`, the defaults apply. `attachments`: upload ids from this thread (at most 10), from the router's note; `prompt` may then be empty |
| `message_task` | `taskId, text, attachments?` | A follow-up to one of this thread's tasks, with files as for `start_task` |
| `stop_task` | `taskId` | Stops one of this thread's tasks |
| `task_status` | `taskId` | State, last action and open approvals |
| `list_tasks` | | This thread's tasks |
| `task_result` | `taskId` | The result text of the task's last turn |
| `handoff` | `fromTaskId, toMachine, project, instructions, mode?` | Starts a linked task (`parentTaskId`) with a brief: the instructions, the source task's result and the commits, branches and files it mentions |
| `list_sessions` | `machine, project` | Existing sessions |
| `resume_session` | `machine, project, sessionId, prompt, fork?: true, mode?` | Continues a session as a task in this thread |
| `rename_thread` | `title` | Renames this thread (1–200 characters, trimmed, as `PATCH /api/threads/:id`); every client hears it as a live `thread` message |
| `cat_emote` | `emote?: grin\|happy\|wink\|blep` (default grin) | Asks the companion cat to play a clip. Not stored: it goes out as a live `{ kind: 'cat', emote }` message to the clients open now, and each cat plays it only when awake and calm (as a poke), else ignores it |
| `rename_task` | `taskId, title` | Renames one of this thread's tasks (as `PATCH /api/tasks/:id`) |

## The task MCP server (`/mcp/task`)

Each task's Claude also gets a small Switchboard MCP server, so the user can ask a task to rename itself or its thread, and so a task can hand a file to the user (`share_file`). The router has no file tool of its own: its prompt ("Files and links") tells it to ask the task that has a file (or a new task in the right project) to call `share_file`, then to point the user to that task's tab. The task instructions tell a task to offer `share_file` for files it just made and to use it when asked for a file.
`POST /mcp/task` with `Authorization: Bearer <token>`: the token is made for each task process (only its sha256 is
kept, in `tasks.token_hash`) and names the task. Other methods get `405`, a missing or unknown token `401`; the same
JSON-only Streamable HTTP as `/mcp`.

| Tool | Arguments | Does |
|---|---|---|
| `rename_task` | `title` | Renames this task |
| `rename_thread` | `title` | Renames the task's thread |
| `share_file` | `path, name?` | Shares a file on the task's machine with the user: `path` is absolute or relative to the project; `name` is a display name for the card (its extension is kept from the file when it has none). Answers `{ link, downloadLink, name, size, expiresAt }` (see Shared files) and adds a `file_shared` event to the task |
| `start_task` | `machine, project, prompt, title?, mode?, model?, effort?` | Asks the user to start a new task in this thread (below). Waits for the answer (up to 30 minutes); answers the new task (`started: true`, its id, state …) or `started: false` |
| `child_tasks` | | The tasks this task started: id, title, machine, project, state, mode and a snippet of the last result |
| `child_task_result` | `taskId, waitSeconds?` | One of them: `state`, `done` and the final reply of its last turn. `waitSeconds` (0–600) waits while it is queued, held, starting or working |
| `stop_child_task` | `taskId` | Stops one of them |

- **The address** (`taskMcpUrlFor` in the coordinator's `config.ts`): a machine whose runner the coordinator reaches on
  127.0.0.1 (the Mac) gets `http://<listen>/mcp/task`; any other (the PC) gets the app's address plus `/mcp/task`:
  `publicUrl` in the coordinator config, or else the vapid `subject` when it is https (tailscale serve passes the path
  through). No address: that machine's tasks get no tools.
- **The runner** writes the config to a temp file (mode 0600, deleted when the process ends) and starts Claude with
  `--mcp-config <file> --allowedTools mcp__switchboard__rename_task,mcp__switchboard__rename_thread,mcp__switchboard__share_file`, without
  `--strict-mcp-config`: the task keeps the user's own MCP servers, and the tools never raise a permission card.
- **Old runners:** the coordinator sends `mcp` in a task spawn only to a runner whose hello lists the `task-mcp`
  feature. A resumed or restarted task gets a new token with each new process. A runner from before a tool was added
  does not allow it up front; the coordinator answers Claude's permission request for any of these tools (`TASK_MCP_TOOLS`
  in `client.ts`) with allow itself, without a card.
- **The instructions** (`taskInstructions`) tell the task to start other tasks with `start_task` and never through the
  REST API (curl, scripts), which would skip the user's approval and is labelled as a script.

### Tasks that start tasks (`start_task`)

- **The card.** `start_task` opens an approval card on the asking task (`kind: "permission"`, `toolName:
  "mcp__switchboard__start_task"`, `START_TASK_TOOL`), and the task waits (`waiting`) like for any card. Its `input` is a
  `StartTaskRequest`: `machine`, `project`, `mode`, `prompt`, `title`, `model`, `effort`, `parent` (the asking task's
  id, title, machine, project and mode) and `depth`; its `reason` says the machine, project and mode in words, and for
  Bypass that the task would run every command without asking. Yes starts the task, No refuses (with what the user typed in the task's box as
  `note` in the answer). The card has no Always. The answer never goes to Claude's process. When
  nobody answers in 30 minutes, or the asking task's process ends, the card is cancelled and nothing starts.
- **The new task** is in the asking task's thread with `source: "task"` and `parentTaskId` = the asking task (a handoff
  also has `parentTaskId`, with `source: "router"`). It is checked (machine, project, online) before the card opens.
- **No more permission than its parent:** `mode: "bypass"` is refused unless the asking task runs in Bypass itself
  (checked again when the user says yes).
- **Limits** (coordinator config `limits`): a task may start at most `maxChildTasks` tasks (default 5, counting cards still
  open; 0 turns the tool off), and tasks started by tasks nest at most `maxTaskDepth` deep (default 2: a task the user
  started may start tasks, and those may start tasks, which may not).
- **Results:** the asking task reads them with `child_task_result` (waiting if it likes) or `child_tasks`; it is not sent a
  message when one finishes. The thread's router is told when the new task finishes a turn, fails or needs the user, as
  for a task the user started directly (held while the router is not running), naming the task that started it.

## Shared files

A task shares a file with the `share_file` tool (above). The coordinator asks the task's runner to check it, keeps a row
(`shared_files`) with an unguessable id (`sf_` and 32 base64url characters) and an expiry (7 days), and adds a task event
`{ type: 'file_shared', shareId, name, mime, size, inline, expiresAt }`, which the web app draws as a card with Open and
Download. The file is never copied: `GET /api/files/:id` streams it from the runner through the coordinator.

- **Access:** the usual Tailscale login, plus the id. An unknown, malformed or expired id is `404`; a machine that is
  offline `409 offline`; a runner that fails `502 runner_failed`. Without `?download=1` the file is shown in place when
  its type allows (`inline`), else saved; `?download=1` always saves (`Content-Disposition: attachment`).
- **Type:** from the file's own extension, never its content or the display name: images (png, jpeg, gif, webp), PDF and
  text (`text/plain; charset=utf-8`, so source, logs, JSON and markdown show as text) are shown in place; HTML and SVG
  are shown in place under `Content-Security-Policy: sandbox; default-src 'none'; …` (no script, no network, an opaque
  origin) and are never served without it; anything else is `application/octet-stream` and always saved. Every answer has
  `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`.
- **Limits:** 100 MB (`SHARE_MAX_BYTES`), checked when shared and again when served.
- **Where from:** the machine's share folder (`<dataDir>/share`, `~/.switchboard/share`, `C:\Users\<user>\.switchboard\share` on
  Windows; the runner creates it at start; always allowed, any project, the router too, no approval), the task's project,
  the temp folder, and (after an approval card) Downloads. A project's
  `.switchboard/uploads/` (what the user attached) may be shared; the rest of `.switchboard`, `.git`, `.ssh` and other
  secrets never. The refusal tells the task to copy the file into the share folder (the runner's message gives its exact path) and share the copy.
- **From the router:** the router MCP server has `share_file { machine, path, project?, name? }`. The router has no task
  to hold an approval card, so it shares only from the share folder (an absolute path, or a bare file name with no `project`), the named project (a
  relative path needs `project`) or the temp folder (an absolute path); Downloads is refused with "ask a task on that machine". The runner is asked with an empty project
  name for the no-project case. The event is the same `file_shared`, appended to the thread's log (`ThreadEventBody`), and
  the web app draws it in the router tab. The row's `task_id` is empty.
- **In Safari:** no token is needed or added. The link's only credential is the Tailscale login header that
  `tailscale serve` adds for any tailnet device, so Safari (not just the app) can open it; the unguessable id and the
  7-day expiry are the rest of the model. A device off the tailnet gets 401.
- **The runner** (feature `share-files`): `POST /shares?project=&path=` checks the path and answers
  `{ id, size, name }`; `GET /shares/<id>?project=` serves a file it issued. A file must be a regular file whose real path
  (symlinks resolved) is inside the share folder (`<dataDir>/share`), the project folder or the temp folder (shared at once), or inside a shareable folder
  (the runner config's `shareRoots`, default the user's Downloads: the user is asked first), so `..` and symlinks that
  lead out are refused; the answer's `scope` is `project` or `outside`. Files
  in `.git`, `.ssh`, `.gnupg`, `.aws`, `.kube`, `.docker` or `.switchboard`, and `.env*`, `.netrc`, `.npmrc`, `*.pem`, `*.key`,
  `id_*` and similar, are never shared. Everything is checked again on each fetch (a file swapped for a symlink since is
  refused), and only ids the runner issued are served. It keeps them for 8 days in `<dataDir>/shares.json` (mode 0600).
- **Approval:** a file with scope `outside` raises an approval card for `mcp__switchboard__share_file` (the input shows the
  path, name and size), whatever the task's mode; the task waits in `waiting` until it is answered. The decision is
  never sent to Claude: `share_file` itself answers the task (shared, or "was not approved"). An unanswered card is
  cancelled after 30 minutes, and a task whose process ends cancels it; both refuse the share. "Always" is not offered.
- **Cleanup:** expired rows are swept hourly; deleting a task or thread removes its rows. The file itself stays where it is.

## Questions and answers

An approval of kind `question` comes from Claude's AskUserQuestion tool. Its `input.questions` lists each question with
its options. Answer with `decision: "allow"` and `answers: { "<question text>": "<chosen label>" }`. A deny with a
`note` tells Claude why.

## "Always" (permission suggestions)

Claude Code sends `permission_suggestions` with most permission requests. `ApprovalInfo.suggestions` keeps them
exactly as sent (an array of permission updates), or is null when it sent none. Approvals stored before plan 6 lack
the field, so treat a missing one as null. For `npm --version` the real CLI (2.1.337) sent:

```json
[{ "type": "addRules", "rules": [{ "toolName": "Bash", "ruleContent": "npm --version" }], "behavior": "allow", "destination": "localSettings" }]
```

- **What "Always" sends:** only the entries the card can describe, unchanged: allow `addRules` and `addDirectories`
  whose rules and directories are all readable, saved to `localSettings`, `projectSettings`, `userSettings` or
  `session`. A mode change (`setMode`), deny rules, `removeRules` and `replaceRules` (which replaces a whole list) are
  never sent. `alwaysUpdates()` in `@switchboard/protocol/permissions` (no zod, safe for the web bundle) picks them,
  or returns null when none is left.
- **`decision: "always"`** is accepted only when `alwaysUpdates(suggestions)` is not null; otherwise the answer is
  `400 bad_request` and the approval stays pending. A question also still needs its `answers`.
- **What Claude gets:** `{ "behavior": "allow", "updatedInput": <the input>, "updatedPermissions": <alwaysUpdates(suggestions)> }`.
  Claude applies them. A `localSettings` rule is written to the project's `.claude/settings.local.json` (above:
  `{ "permissions": { "allow": ["Bash(npm --version)"] } }`), so Claude stops asking for that command in that project.
- **The approval** is then `allowed`, like an allow. The audit log records `approval_always`.
- **Showing what it grants:** `alwaysGrants(suggestions, project)` groups the same entries by destination: each rule's
  content (`npm --version`), or its tool name when it has none, and each directory. The card shows **3 Always** only
  when there is one, and its footnote names the destination: localSettings "in <project>", projectSettings "in
  <project>'s shared settings", userSettings "in every project", session "for the rest of this task". For the example
  above: "Always = don't ask again for `npm --version` in demo".

## Task states

`queued` (waiting for a slot) · `held` (its machine is offline) · `starting` · `working` · `waiting` (an approval is
open) · `idle` (turn done, process alive) · `asleep` (process stopped after being idle) · `stopped` · `interrupted`
(the process was lost) · `failed` · `paused` (usage limit, until `pausedUntil`) · `expired` (held too long).
A message to an `asleep`, `stopped`, `interrupted`, `failed` or `expired` task resumes its session.

## Subagents

`TaskInfo.subagents` lists the subagents (Agent tool calls) of the task's live process: those running, and those that
ended since the last message sent to the task (at most 20; the oldest ended ones go first). Each is a `SubagentInfo`:
`{ id, description, agentType, status: "running" | "completed" | "failed" | "stopped", action, background, toolUses,
startedAt, endedAt }`. `action` is its latest step ("Reading a.txt"), then the first line of its report once it ends.
The coordinator builds the list from Claude's `system/task_*` lines (docs/notes/claude-cli.md, "Subagents") and keeps
it in memory only: the field is absent when the list is empty, after the process ends, and after a coordinator restart
(a running subagent comes back with its next progress line). Every change sends a `task` live message. A subagent that
ends adds a `notice` ("Subagent “…” finished", "failed", "was stopped").

A task can be `idle` with subagents still running: Claude Code 2.1.339 runs Agent calls in the background by default,
so the turn ends while they work, and Claude starts a turn of its own to report when they finish. The idle timer does
not end a process while its subagents run.

## Background jobs

`TaskInfo.backgroundJobs` lists the background jobs (a Bash run with `run_in_background`, a monitor) the task's live
process has running: `{ id, description }` each. Claude may have ended its turn to wait for one, so an `idle` task with a
job is waiting, not finished; the web app shows a still hourglass on its tab, rows and pane. Built from the same
`system/task_*` and `background_tasks_changed` lines as the subagents (subagents are not jobs), kept in memory only: absent
when none run, after the process ends, and after a coordinator restart (the next `background_tasks_changed` brings it back).
Every change sends a `task` live message, and the idle timer does not end a process while a job runs. No runner change:
the lines are in the stream the coordinator already reads.

## Events

Each thread and each task has its own event log with `seq` from 1 and no gaps. Task events: `user_message`,
`assistant_text`, `tool_use`, `tool_result`, `approval_requested`, `approval_decided`, `auto_blocked`, `turn_done`,
`state`, `mode`, `notice`. Thread events: `user_message` (with `target`: the machine of an `@` message, or null for
the router, `bypass`, and `source: "script"` when a script posted it), `router_text`, `router_state` (when the router fails), `task_created`, `task_state`,
`task_deleted` (`taskId`, `title`), `notice`. Shapes: `TaskEventBody` and `ThreadEventBody` in `client.ts`. A `user_message` with files (task or thread)
also has `attachments` (see Attachments). A `user_message` or `assistant_text` with `imported: true` came from an
imported session (see Importing chats); `sentAt` is when it was sent there.

## Push and presence

Pushes go to every subscribed device, with one exception. While Switchboard is in use on any device (phone, tablet or
desktop), and the Settings' `quietWhileOnDesktop` is on (the default; the name predates the rule), no push goes out. The
rule is the same for every kind (approvals, reminders, finished turns, failures, needs-login, pauses, usage).

- **Presence:** each client sends `{ "kind": "presence", "device": "phone" | "tablet" | "desktop", "endpoint": string |
  null, "active": boolean, "away"?: true }` on `/ws` (`ClientPresence` in `client.ts`).
  - It sends one after every `hello`, when its push subscription changes, while the user uses it (at most every 30 s), and
    (a phone or tablet only) when the app goes to the background.
  - A phone or tablet counts as used the whole time its app is in front (it reports `active: true` every 30 s while the
    page is visible): the user may be reading it without touching it. iOS stops those reports in the background.
  - `device` is `phone` for a touch-only screen (`(hover: none) and (pointer: coarse)`) whose short side is under
    600 CSS px, `tablet` for a bigger one (an iPad without a trackpad), else `desktop` (an iPad with a trackpad too).
  - `endpoint` is the browser's push subscription, or null.
  - `active: true` means the user just used the client: a touch, click, mouse move, key or wheel, the window gaining focus,
    or the page becoming visible. `active: false` reports the device and endpoint and keeps the last use.
  - `away: true` (with `active: false`): a phone or tablet app went to the background (`visibilitychange` to hidden, or
    `pagehide`), so it stops being in use at once. iOS suspends a backgrounded home-screen app without closing its
    socket, so without it a phone or iPad would hold pushes back for up to 2 minutes. A desktop never sends it: its
    tab may be hidden behind the window the user is working in.
- **In use:** a client is in use from an `active` report until 2 minutes later (`ACTIVE_MS` in the coordinator's
  `presence.ts`). It also stops being in use when its socket closes: the tab is closed, or a missed ping after a
  sleeping PC (30–60 s).
- **Who gets a push:** nobody while any client is in use, the phone included (the user sees the app there). Otherwise
  every subscription. Pushes resume once every client is closed or disconnected, every phone or tablet app has gone to
  the background, and no desktop has been used for 2 minutes.
- **Memory only:** presence is not stored. After a coordinator restart every device gets pushes until clients report
  again (each does on reconnect). Older clients that send no presence never hold pushes back.

## Live messages (`/ws`)

The server sends JSON messages. The client may send presence reports (above); anything else it sends is ignored. The
server pings every 30 s and drops a client that does not answer.

| `kind` | Fields | Sent when |
|---|---|---|
| `hello` | `serverTime` | First, on every connection |
| `thread_event` | `threadId`, `event` | An event is added to a thread |
| `task_event` | `taskId`, `threadId`, `event` | An event is added to a task |
| `task_delta` | `taskId`, `threadId`, `text` | Claude streams text (never stored; the full text arrives as `assistant_text`) |
| `task` | `task: TaskInfo` | A task's card changes (state, detail, last action, cost, mode, `commandsVersion`) |
| `thread` | `thread: ThreadInfo` | A thread is created, its router changes state or its queue changes, or it is renamed, pinned, grouped, archived (by hand or auto-archive), given a work status or parking note, or given task defaults |
| `groups` | `groups: GroupInfo[]` | The user's groups changed (created, renamed, deleted, reordered, or a thread was put in a new one): the whole list in order |
| `thread_deleted` | `threadId` | A thread was deleted, with its tasks, their events and approvals: drop them |
| `thread_delta` | `threadId`, `text` | The router streams text (never stored; the full text arrives as `router_text`) |
| `machine` | `machine: MachineStatus` | A machine's status changes (its health, read every 30 s, or a task taking or freeing one of its slots) |
| `approval` | `approval: ApprovalInfo` | An approval opens, is decided or is cancelled |
| `usage` | `usage: UsageInfo` | A new usage reading for one machine (`usage.machine`) |

**Catching up:** keep the last `seq` seen per open thread and task. After connecting (and after every reconnect),
fetch `GET …/events?after=<seq>` for each, then apply live messages, skipping any `seq` already applied.

## GPT tasks

A task created with `agent: "codex"` runs on the Codex CLI of its machine, signed in with the user's ChatGPT plan
(docs/notes/codex-cli.md). It is followed, stopped, resumed and approved like any task. Differences:

- **Auto** is Codex's sandbox: the project and the temp folders are writable, there is no network, and anything else asks
  on an approval card. "Always" on a card lasts for the rest of the task (Codex's `acceptForSession`), never longer.
  **Bypass** turns the sandbox and the questions off, as for Claude, and only when the task is in Bypass.
- No model given: the default model of the account (Codex's `model/list`), not Codex's own config default. The thread's,
  machine's and Settings' default model and effort are Claude's and do not apply to a GPT task.
- Missing, older than 0.165.0, or signed out on the machine: the task fails at start with what to run there.
- **Which machines can.** `MachineStatus.gpt` is `{ ready, problem }`: `ready` when the machine is connected, its runner
  can run GPT tasks and its Codex is there, new enough and signed in (as the runner last checked: it looks again every
  few minutes); `problem` says what to do there when not (or warns of an API-key sign-in when ready).
- **In the app.** In a thread's Router tab, the model pill's menu has an AI group: Claude (the default) or GPT (Codex).
  With GPT the pill says "GPT", the Claude model and effort groups go, and a message to a machine starts (or continues)
  a GPT task there. It is kept per thread until the page reloads. While the target machine cannot run GPT, its `problem`
  shows under the box and Send sends nothing. A GPT task's pane shows "GPT" in place of the model and effort pill.
- Not yet: choosing a GPT model or effort in the app (the API takes `model` and `effort`, but there is no list of the
  account's models to pick from yet), images and files sent to Codex (it gets the saved-files note only; no inline
  images), GPT usage meters (Codex's rate-limit windows are not read into Usage), slash commands, and question and plan
  cards. The router (`start_task` with `agent: "codex"`) and tasks (their
  `start_task`, whose card names the AI) can start GPT tasks; a task in Auto can never start one in Bypass.
