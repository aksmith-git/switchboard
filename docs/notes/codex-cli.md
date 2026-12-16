# The Codex CLI, as probed

Switchboard runs GPT tasks through the OpenAI Codex CLI, signed in with the user's own ChatGPT plan (never an API key).
This note records what the real CLI does, as `scripts/probe-codex.ts` found it. The recorded, scrubbed lines are in
`testing/fixtures/codex` and `packages/runner/test/codexFixtures.test.ts` checks the shapes the runner relies on.

Probed with: Codex CLI 0.165.0 (an alpha the Codex desktop app ships), on macOS, signed in with ChatGPT. Re-run the probe
after every Codex upgrade: `codex app-server` is marked experimental and its protocol changes between releases.

```
node scripts/probe-codex.ts                 # print a summary of each scenario (uses a few short turns of the plan)
node scripts/probe-codex.ts --record        # also write the scrubbed fixtures
node scripts/probe-codex.ts --only basic    # one scenario (resume runs basic first)
```

Each scenario runs in a new temp folder with made-up content. The unscrubbed recordings stay in that temp folder; read
the fixtures before committing them, and run `npm run release:check -- --tree`.

## Where the CLI is

`packages/runner/src/codexLocator.ts` looks in `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, the native
binary inside an npm install of `@openai/codex` (on Windows that one, never the `.cmd` shim, which cannot be spawned
without a shell), and on macOS the CLI the Codex desktop app keeps for itself
(`~/.codex/plugins/.plugin-appserver/codex-cli/CodexCLI.app/Contents/MacOS/codex`). `codexPath` in the runner config
overrides the search. The newest one that answers `--version` wins. Older than 0.165.0 is refused.

`codex login status` exits 0 when signed in, and says "ChatGPT" or "an API key". Switchboard judges by the exit code and
reads only which of the two it is; the output is never logged or kept (it can show part of a key).

## The protocol

`codex app-server` speaks JSON-RPC 2.0 without the `"jsonrpc"` member, one JSON object per line on stdin and stdout.
`codex app-server generate-ts --out <dir>` writes the full TypeScript types of the installed version.

1. `initialize {clientInfo, capabilities: {experimentalApi: true}}`, then the notification `initialized`.
2. `account/read {refreshToken: false}`: `{account: {type: "chatgpt", email, planType} | null, requiresOpenaiAuth}`.
3. `model/list {}`: `data[]` with `id`, `displayName`, `isDefault`, `supportedReasoningEfforts[].reasoningEffort`
   (`low` … `max`), `defaultReasoningEffort` and `inputModalities` (`text`, `image`).
4. `thread/start {model, approvalPolicy, sandbox, config}` or `thread/resume {threadId, …the same}`; the answer has
   `thread.id`, `model`, `reasoningEffort`, `approvalPolicy` and the effective `sandbox` policy. Thread ids are UUIDv7,
   so they fit Switchboard's UUID session ids. `cwd` defaults to the process's own folder.
5. `turn/start {threadId, input: [{type: "text", text, text_elements: []}, {type: "localImage", path}], effort, model,
   approvalPolicy, sandboxPolicy}`: the answer comes at once; the turn streams notifications:
   - `turn/started {turn: {id}}`;
   - `item/started` and `item/completed` with an `item` of type `userMessage`, `agentMessage` (`text`),
     `commandExecution` (`command`, `exitCode`, `aggregatedOutput`), `fileChange` (`changes[].path`), `mcpToolCall`
     (`server`, `tool`, `arguments`), `webSearch`, `reasoning`, `plan` …;
   - `item/agentMessage/delta {delta}`: the reply as it is written;
   - `thread/tokenUsage/updated`, `account/rateLimits/updated`, `thread/status/changed` and others;
   - `turn/completed {turn: {status: completed | interrupted | failed, error, durationMs}}`. Its `items` is empty: the
     reply is the last `agentMessage` item.
6. `turn/steer {threadId, expectedTurnId, input}` adds a message to the running turn.
7. `turn/interrupt {threadId, turnId}`: the turn ends `interrupted` at once. A command it was running never gets its
   `item/completed`.

Unknown notifications are many (moderation, read state, goals, realtime …): a client ignores what it does not use.

## Modes: approvals and the sandbox

A thread's `approvalPolicy` (`on-request`, `never`, …) and `sandbox` (`read-only`, `workspace-write`,
`danger-full-access`) default to the user's `~/.codex/config.toml`. **A config that says `never` and `danger-full-access`
applies to any thread started without them** (the probe's hostile-config scenario). Sent explicitly, they win. So the
runner sends them on every thread start and resume and every turn, and also passes them as `-c` overrides on the command
line (`packages/runner/src/agents/codexArgs.ts`, `codexPermissions`):

| Switchboard | approvalPolicy | sandbox | network |
|---|---|---|---|
| Auto | `on-request` | `workspace-write` | off (`sandbox_workspace_write.network_access=false`, checked to work) |
| Bypass | `never` | `danger-full-access` | on |

`workspace-write` allows writes in the project and in the temp folders (`$TMPDIR`, `/tmp`); anything else (the home
folder, network) fails inside the sandbox. With `on-request`, the model then asks to run the command outside the sandbox:
`item/commandExecution/requestApproval` (a JSON-RPC request with an `id`) with `command`, `cwd`, `reason`,
`proposedExecpolicyAmendment` and `availableDecisions`. The client answers `{id, result: {decision}}`:

- `accept`: this once; `acceptForSession`: this command for the rest of the thread (probed: the command ran);
- `decline`: the model is told and carries on; `cancel`: ends the turn;
- `acceptWithExecpolicyAmendment` and `applyNetworkPolicyAmendment` write lasting rules: Switchboard never sends them.

Whether the model asks or gives up is its own choice: in a read-only sandbox it once reported the write as blocked
without asking, and once asked. `item/fileChange/requestApproval` exists (`grantRoot`) but did not come up: the model
wrote files with shell commands.

`serverRequest/resolved {requestId}` follows each answer.

## Models and limits

- `model/list` gives the models the signed-in account can use. Codex's own default (the config's `model`) may not be
  one of them: the turn then fails with `codexErrorInfo: "modelNotFound"` ("The '…' model is not supported when using
  Codex with a ChatGPT account"). Switchboard's "Default" for GPT is `model/list`'s `isDefault` model, passed
  explicitly.
- Effort is `low` … `max` per model (`supportedReasoningEfforts`).
- `account/rateLimits/read` and the notification `account/rateLimits/updated` (after each response): `primary` and
  `secondary` windows of `{usedPercent, windowDurationMins, resetsAt}` (Unix seconds). A plan without a second window
  sends `null`. `rateLimitReachedType` is set when a limit is hit (`codexErrorInfo: "usageLimitExceeded"` on the turn).
- Turns report tokens (`thread/tokenUsage/updated`), never a price.

## Errors

- Signed out (an empty `CODEX_HOME`): `account/read` gives `account: null`; a turn retries five times
  (`error` notifications with `willRetry: true`, about 15 s) and then fails with
  `codexErrorInfo: {httpConnectionFailed: {httpStatusCode: 401}}`. Check `account/read` before starting a turn.
- `codexErrorInfo: "unauthorized"` is the documented signed-out error; treat both as "sign in to Codex".
- Errors arrive as an `error` notification and again as the failed turn's `turn.error`.

## The Switchboard MCP server

A task's Codex gets Switchboard's task tools through `-c mcp_servers.switchboard.url=…`,
`bearer_token_env_var="SWITCHBOARD_TASK_TOKEN"` (the token is in the child's environment, never on the command line)
and `default_tools_approval_mode="approve"` (its values: `auto`, `prompt`, `writes`, `approve`), so Switchboard's
tools never raise Codex's own approval; `start_task` and sharing outside the project ask on Switchboard's card.

## Not done yet in Switchboard

- **GPT usage meters.** `account/rateLimits/updated` is not read into Usage: the 5-hour and weekly meters are Claude's.
- **Inline images.** Attachments reach a GPT task only as the saved-files note, never as `localImage` input.
- **A GPT model picker.** The app starts GPT tasks on the account's default model; `model/list` is only read by the
  runner at the start of a task, so the app has no list to offer.

The app's Claude/GPT choice itself is in docs/notes/api.md "GPT tasks".
