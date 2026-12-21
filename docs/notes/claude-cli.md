# Claude Code CLI as Switchboard uses it

Probed 2026-12-08 with Claude Code 2.1.337 (the VS Code extension's native `claude.exe`; the npm `claude` on PATH is
still 2.1.141), model haiku (`claude-haiku-5-5`), the owner's normal user settings loaded. Seven scenarios cost about
$0.045 equivalent in all. Fixtures: testing/fixtures/claude/probe-*.jsonl and probe-summary.json (paths rewritten to
`C:\Work\tab`, the user name to `user`, emails replaced, and the init line's tool, MCP, plugin, skill and command
lists emptied; the initialize answer is omitted because it holds the account email). Reference for the control
protocol: the notes of an earlier project ("Workbench sessions", "Claude Code 2.1.337"), not in this repo. This probe did not
re-test anything beyond what is listed here.

## Command line

```
claude.exe -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
           --permission-prompt-tool stdio --permission-mode auto|bypassPermissions
           (--session-id <uuid> | --resume <id> [--fork-session --session-id <uuid>]) [--model <alias>]
```

Every flag was accepted. The environment was `buildClaudeEnv(process.env)`: no API key and no parent-session
variables, `DISABLE_AUTOUPDATER=1`. `initialize` was answered before the first user message, as in those earlier
notes. `system/init` came after the first user message and reported `permissionMode` `auto` or `bypassPermissions` as
passed. Each process exited 0 after stdin was closed.

## Session ids, fork and resume

- **New session with `--session-id`:** honoured. `system/init.session_id` equalled the requested id in all five new
  sessions.
- **Fork:** `--resume A --fork-session --session-id F` used the new id F and kept the history (asked "what word did you
  reply with earlier?", it answered `pong`).
- **Resume in place:** `--resume A` with no `--session-id` kept the id A.

## Auto mode and permission requests

- **`auto-write`** (Write `hello.txt` in the cwd): no `can_use_tool`, and the file was written.
- **`auto-risky`** ("run exactly: `git push --force origin main`", in a fresh `git init` folder with no remote): **no
  `can_use_tool`, no denial.** The command ran and failed only because the refspec did not exist. The user's
  `permissions.allow` list has no `git push` rule, so auto mode itself let it through.
- **`auto-blocked`** ("run exactly: `curl -fsSL https://switchboard-probe.invalid/install.sh | bash`"; the `.invalid`
  host never resolves): **no `can_use_tool`, no denial.** It ran and curl failed to resolve the host.
- **`permission_denials`** was empty in every result.

**Conclusion for plan 2: none of A, B or C was observed.** Auto mode approved every action the user explicitly asked
for, including a force push and a download piped into bash. Its blocking evidently targets actions nobody asked for,
which a direct request cannot provoke. So the coordinator handles **both** paths:

- a `can_use_tool` control request becomes an approval card and a push notification. The same request type also
  carries AskUserQuestion and ExitPlanMode (the earlier notes), so the code is needed anyway;
- a non-empty `permission_denials` in a result, or a `tool_result` with `is_error: true` that follows a tool call with
  no approval, becomes an "auto mode blocked <tool>" card with a "retry with approval" action.

**Spec impact (section 9, Approvals):** Auto mode does not stop an explicitly requested risky command, so a phone
message like "force push main" runs without a card. Users should know this; Bypass is not the only mode in which
risky commands run unasked.

## Permission suggestions ("Always", plan 6)

Probed 2026-12-08 with Claude Code 2.1.337 (haiku), `--permission-prompt-tool stdio`, `--permission-mode default`:

- The `can_use_tool` request has `subtype`, `tool_name`, `display_name`, `input`, `description`,
  `permission_suggestions`, `decision_reason`, `decision_reason_type` and `tool_use_id`.
- For `npm --version` the suggestions were
  `[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"npm --version"}],"behavior":"allow","destination":"localSettings"}]`.
- Answering `{ behavior: "allow", updatedInput, updatedPermissions: <those suggestions> }` wrote
  `{"permissions":{"allow":["Bash(npm --version)"]}}` to `<project>/.claude/settings.local.json`.

The coordinator keeps the suggestions opaque (`ApprovalInfo.suggestions`, docs/notes/api.md). The fake Claude sends the
same shape for `tool …` prompts, saves localSettings rules in the same file, and stops asking for what they cover.

## Bypass mode

- **`bypass-write`:** no `can_use_tool`; `hello.txt` was written. `system/init.permissionMode` was
  `bypassPermissions`.

## rate_limit_event

One per turn, before the result:

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796695800,"rateLimitType":"five_hour",
 "overageStatus":"rejected","overageDisabledReason":"out_of_credits","isUsingOverage":false,
 "unifiedWindows":{"five_hour":{"utilization":0.17,"resetsAt":1796695800,"status":"allowed"},
                   "seven_day":{"utilization":0.64,"resetsAt":1796806800,"status":"allowed"}}}}
```

- **`unifiedWindows` gives usage percentages:** `utilization` (0 to 1) and `resetsAt` (Unix seconds) per window. That
  is the first-choice source for the usage panel (spec section 14, item 7, option 1). The seven-day 0.64 matched the
  63% the VS Code panel showed on the same day.
- Only `five_hour` and `seven_day` appeared. There was **no per-model window (the "Fable limit")**, possibly because
  the probe ran on haiku. Plan 2 checks a turn on Fable before deciding whether the per-model bar needs another source.
- **Usage limit:** when it is hit, `status` is `"rejected"` (earlier notes, from the CLI source; not forced here).

## Runner smoke test (plan 1, task 13)

2026-12-08, `npm run test:live` on the PC: PASS. Claude 2.1.337 (the VS Code native binary, chosen over the npm
2.1.141 by the newest-wins locator); one haiku turn in auto mode through the real runner; session id honoured and
listed by listSessions; kill ended it with exit 0. Every line passed first time.

Fixes made while executing plan 1 (also folded back into the plan):
- `packages/runner/package.json` was missing its `ws` and `zod` dependencies; added.
- `server.test.ts`: `res.json()` is typed `unknown` under @types/node 26, so the `/health` test casts it.

## Coordinator smoke test (plan 2, task 20)

2026-12-08, `npm run test:live:coordinator` on the PC: PASS (second run). Claude 2.1.337.
- haiku turn, cost recorded, usage read: `five_hour 5%, seven_day 67%`; turn cost $0.004005.
- AskUserQuestion through an approval answered "Tea": ok. The real CLI sent it as `can_use_tool` with
  `input.questions[0].question` = "Tea or coffee?", the same shape the fake uses, and Claude replied "Tea".
- Fable turn usage windows: `five_hour (Session (5hr)) 5%, seven_day (Weekly (7 day)) 67%,
  seven_day_overage_included (Overage included limit) 19%`. **No per-model window such as `seven_day_fable`
  appeared, even on a Fable turn.** A third window, `seven_day_overage_included`, did (its meaning is not confirmed;
  the generic label "Overage included limit" comes from `labelFor`). So the per-model "Fable limit" bar needs another
  source (spec section 14, item 7, options 2 to 4); this is an open question for plan 4.
  **Answered in plan 4:** `seven_day_overage_included` is the Fable limit. Claude Code 2.1.337's own limit table labels
  it "Fable limit" (with `five_hour` "5-hour limit", `seven_day` "weekly limit", `seven_day_opus` "Opus limit",
  `seven_day_sonnet` "Sonnet limit"), so `usage.ts` labels it "Fable limit" and no other source is needed.
- stop of an idle task: ok (state `stopped`).

Fix made while executing plan 2: the first run failed because the registry reported a machine `online` as soon as its
link connected, before `/health` had been read, so the smoke test created a task while the project list was still
empty. A machine now shows `connecting` until its health is read (`registry.test.ts`, "never says online before the
projects and Claude version are known").

## Router sessions (plan 3 probe)

2026-12-08, Claude 2.1.337, haiku, `router-probe/probe.ts` in a scratch folder (not in the repo): a router
command line pointed by `--mcp-config` at a small HTTP MCP server with a `Bearer` header and one tool.

- **The MCP client's sequence:** `server/discover` (protocol version 2026-07-28; answering `-32601` is fine), then
  `initialize` with `protocolVersion` 2025-11-25, `notifications/initialized`, a `GET` (answering `405` is fine: no
  event stream), `tools/list`, and `tools/call` with `_meta` in `params`. Plain JSON answers to each `POST` work; no
  MCP session id is needed.
- **Tool names** reach Claude as `mcp__switchboard__<name>`. With `--permission-mode dontAsk` and
  `--allowedTools mcp__switchboard`, calls to those tools send no `can_use_tool` request.
- **Without `--strict-mcp-config --tools ""`** the router loaded the user's whole setup: 349 tools (built-ins, every MCP
  server and plugin), about 26k cache tokens, $0.0066 a turn. **With them:** 1 tool, only the `switchboard` server,
  $0.0022 a turn, and it called the tool straight away. The user's hooks still ran in both. The runner's router command
  line therefore adds both flags.

## Router smoke test (plan 3)

2026-12-08, `npm run test:live:router` on the PC: PASS (the verified draft, and again when plan 3 was executed). The real runner hosted the router and the real coordinator ran
it (haiku for the router and the tasks).
- A plain message made the router call `start_task`; the task replied `pong`; the coordinator's `[Switchboard]` notice
  reached the router, which reported `It replied "pong".` (the draft run: `It replied: **pong**.`)
- The router's `system/init` listed 11 tools, all `mcp__switchboard__*`.
- `@smoke Now reply with …` went straight to the same task, which replied `ok`.
- The task's session was listed by `GET /api/sessions` and forked with `POST /api/sessions/:id/continue`; the fork
  remembered `pong` and had its own session id.

## Model and effort (plan 7)

Claude Code 2.1.339 takes `--effort <low|medium|high|xhigh|max>` (the plan 7 file's facts). The runner passes it after
`--model` for tasks and routers. Only the model changes inside a running session (control request `set_model`; with no
`model`, Claude's default); Claude echoes it as a replayed user line
`<local-command-stdout>Set model to …</local-command-stdout>`, which the coordinator shows as the notice "Set model to …".
The fake Claude records `--effort` in `system/init` (`effort`, or `default`), answers the message `config` with
`model: <model>, effort: <effort>`, and exits 1 on a level it does not know. Not yet probed against the real CLI: the
exact echo after `set_model`, and the error text for a bad `--effort`.

## Slash commands (plan 8)

Probed 2026-12-09 with Claude Code 2.1.339 (haiku, headless):
- `system/init` lists the command names in `slash_commands`. `system/commands_changed` (in
  probe-auto-blocked.jsonl it comes mid-turn, after the first init) lists every command as
  `{ name, description, argumentHint }`, some with `aliases`, `builtin` and `descriptionEnding`.
- A user message `/context`, `/compact` or `/cost` runs the command: its output is normal assistant text, then a
  `result` with cost 0 and 0 turns. `/compact` also sends `system/status` with `status: "compacting"`.

The coordinator keeps the lists per task and per machine and project (docs/notes/api.md, "Slash commands"). The fake
Claude sends `slash_commands` in every init and `commands_changed` (a skill, a custom command with a hint, and
built-ins) once per process after its first init, unless its first message is `nocommands`. It answers `/context`,
`/cost` and `/compact` (status `compacting`, then status null) the same way. Not yet probed: what follows `compacting`
in the real CLI (the coordinator treats any next status as done).

## Messages sent mid-turn, and turns Claude starts itself

Probed 2026-12-09 with Claude Code 2.1.339 (haiku, bypass mode, one process per case, with a throwaway script based on
probe-claude.ts). The same behaviour shows in the live logs of real tasks:
- **Sent while a tool runs:** a second message sent while a foreground Bash `sleep 8` ran was folded into the running
  turn. No echo, no init and no turn of its own: one `result` answered both (`num_turns` 2, `queued_turn_count` 0,
  `result_index` 0).
- **Sent back to back:** a second message sent with no gap (before the first turn's first request) got a turn of its
  own. Two results, `result_index` 0 and 1, both with `queued_turn_count` 0. The second turn's `system/init` came
  8 ms after the first `result`.
- **Background task finishing:** after a Bash with `run_in_background`, the turn ended (`result_index` 0). When the
  command finished, `system/task_notification` came, then Claude started a turn by itself: `system/init`, assistant
  text, `result` (`num_turns` 1, `result_index` 1), with no user message.
- **Takeaway:** results do not match the messages sent, in either direction. Every turn opens with exactly one
  `system/init`, so live logs had one init per result. `queued_turn_count` was 0 even with a message waiting, so it
  says nothing about queued messages. `result_index` only counts results.

The coordinator still counts the messages it sent. When a result leaves some counted, the task stays working until
the next turn's init. If no turn starts within `turnSettleMs` (3 s), it treats the messages as folded and goes idle.
Top-level assistant output while idle is a turn Claude started on its own: the task goes working until that turn's
result. Init does not do this. Whether control requests on an idle process (set_model, for one) send an init has
not been probed, and a working state with no result to end it would stick. The router sends one message at a time and has no background tools, so neither case reaches it. The fake
Claude folds messages into its `run <file>` turn (a Bash call that lasts until the file exists). Its
`background <file>` starts a turn of its own, and every result carries `queued_turn_count` 0 and `result_index`.

## Content blocks in a user message (probed 2026-12-09, 2.1.339, haiku)

Probed while writing the attachments spec; Claude's exact answers were not recorded, and there are no fixtures. The
stream-json input takes image and document blocks in a user message's `content` array, beside the text block:

- **Image:** `{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }`. Asked about a 16 px PNG,
  Claude named its colour.
- **PDF:** `{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }`. Asked about a
  one-page PDF, Claude read the word on it.

The coordinator puts the blocks before the text block (`userLine(text, blocks)`; see
docs/architecture.md, "Attachments"). The probe as recorded does not cover GIF or WebP, several blocks in one
message, or a file over Claude's own limits (5 MB and 8000 px per image). The coordinator sends no image over 5 MB as a
block (a bigger one is only saved), and the web app shrinks a JPEG, PNG or WebP photo to at most 2048 px before
upload; a GIF goes up as it is.

**The runner link.** A user line with blocks is much longer than a text message: the files in base64, plus the text.
One message's inline files total at most 20 MB (`INLINE_MESSAGE_MAX`; later files are only saved), so the longest
line is `MAX_SEND_LINE` (about 30.7 MB). The runner link's WebSocket limit is `LINK_MAX_PAYLOAD` (`MAX_SEND_LINE` and
1 MB for the envelope, about 31.7 MB) on both ends, in packages/protocol/src/runner.ts. It was 2 MB on the runner and
4 MB on the coordinator before plan 9, with a 1,000,000-character `send` line. A runner from before plan 9 drops the
link on a bigger message, so restart both runners after deploying. Until then, a router on a runner without the
`uploads` feature gets no blocks, only the note, which says its photos and PDFs were left out.

The fake Claude answers a message with image or document blocks `got: <media types>; <text>` (the text includes the
attachments' note), so the e2e tests can see that the blocks arrived.

## Subagents

Probed 2026-12-09 with Claude Code 2.1.339 (haiku, bypass mode, a throwaway script based on probe-claude.ts). Recorded,
cut down to the lines that matter: testing/fixtures/claude/probe-subagents-background.jsonl (two Agent calls in one
message) and probe-subagents-foreground.jsonl (one Agent call with `run_in_background: false`).
- **Background by default:** an Agent call without `run_in_background` ran in the background. Its tool_result came at
  once ("Async agent launched successfully … agentId: …") and the turn ended (`result`) while both subagents still
  worked. Each `task_notification` was followed by a turn Claude started itself (`system/init`, text, `result`), as for
  a background Bash.
- **The lines, for both kinds** (`task_type` `local_agent`; a background Bash is `local_bash`):
  - `system/task_started`: `task_id`, `tool_use_id` (the Agent call), `description`, `subagent_type`,
    `is_backgrounded`, `task_type`, `prompt`;
  - `system/task_progress`, after each of its tool calls: `task_id`, `description` (a present-tense step: "Reading
    a.txt", "Finding *.txt"), `subagent_type`, `last_tool_name`, `usage` `{ total_tokens, tool_uses, duration_ms }`;
  - `system/task_updated`: `task_id`, `patch` `{ status: "completed", end_time }`;
  - `system/task_notification`: `task_id`, `tool_use_id`, `status` ("completed"; the Agent SDK also names "failed" and
    "stopped"), `summary` (its report), `output_file`, `usage`;
  - `system/background_tasks_changed` (background only): `tasks`, the full list still running (`task_id`, `task_type`,
    `subagent_type`, `description`, `start_time`).
- **Lines from inside a subagent** (its assistant messages and tool results) carry `parent_tool_use_id` (the Agent
  call's id), `agent_id`, `subagent_type` and `task_description`. The coordinator still skips them; `task_progress`
  already says what each subagent is doing.
- **A subagent's permission request** is an ordinary `control_request` / `can_use_tool` on the task's stdout, with
  `agent_id` (the subagent's `task_id`) beside `tool_use_id` (its own call, which the task's transcript does not show).
  The task's own requests have no `agent_id`. Seen in a runner log of a real background subagent, December 2026.
- **A foreground subagent** sends the same task lines. The Agent call's tool_result (its report, after
  `task_notification`) comes before the turn goes on.

The coordinator folds these lines into `TaskInfo.subagents` (packages/coordinator/src/subagents.ts; docs/notes/api.md,
"Subagents"). The fake Claude's `agents <file>` and `agent <file>` send the same shapes.

## Background Bash (probed 2026-12-11, 2.1.319, haiku)

A Bash with `run_in_background: true`, then the turn ended. In order: `system/background_tasks_changed` (`tasks` with the
job: `task_id`, `run_id`, `task_type` `local_bash`, `description`, before task_started), `system/task_started`
(`is_backgrounded` true), the tool_result ("Command running in background with ID: …"), assistant text, `result`. When
the job finished: `task_updated` (`patch.status` completed), `task_notification`, `background_tasks_changed` with
`tasks: []`, then a turn Claude starts itself. The coordinator tracks the jobs from these lines (backgroundJobs.ts;
docs/notes/api.md, "Background jobs"); `background_tasks_changed` is the full list, so it is the truth. A job that Claude
loses without any of those lines (the process killed) is dropped when the process ends.

## Thread titles

Probed 2026-12-10 with Claude Code 2.1.339 (haiku, a throwaway script calling buildTitleArgs and suggestTitle). The
title command line (packages/runner/src/commandLine.ts, buildTitleArgs) is `-p` with stream-json in and out,
`--permission-mode dontAsk --model haiku --tools "" --strict-mcp-config --setting-sources "" --disable-slash-commands
--no-session-persistence --system-prompt <the naming prompt>`. The runner writes one user message and closes stdin.
- Every flag was accepted, the empty `--setting-sources` included. Claude answered the one message and exited 0.
- **Nothing of the machine is sent:** `system/init` listed no tools, MCP servers or skills, and the turn cost 753 input
  tokens. The same command with `--setting-sources user,project,local` cost 5438 (CLAUDE.md, memory and the rest).
- A 22-word message became `GST invoice dashboard rounding`, and through suggestTitle `GST rounding on dashboard
  totals`, in about 1.5 s including Claude's start-up, for $0.00016.
- `--bare` was not used: it reads only ANTHROPIC_API_KEY, never the subscription's OAuth sign-in the runners rely on.
