# Codex sessions, as Switchboard reads them

Switchboard imports Codex chats (OpenAI's Codex: its CLI, VS Code extension and desktop app) as Claude tasks. It only
reads Codex's files; it never writes, moves or deletes them, and it cannot run Codex itself. The reader is
`packages/runner/src/codexSessions.ts`; what an import does is in [api.md](api.md), "Importing chats".

## Where this comes from

The format below was found by inspecting the structure (line types and key names, not the content) of the session files
a Codex desktop app wrote on a Mac (`cli_version` 0.165.0-alpha, December 2026). Codex's documentation and source were not
checked against it. The older `event_msg` `user_message` / `agent_message` fallback and the `codex_cli_rs` /
`codex_vscode` originators come from what is known of earlier Codex versions (its open-source `codex-rs` rollout types),
not from files seen here. Codex's format is not a documented, stable interface, so the reader takes only what it needs
and skips whatever it does not recognise. The tests use made-up files of the same shape (`codexRollout` in
`packages/coordinator/test/runners.ts`), never real chats.

## Files

- `$CODEX_HOME` (default `~/.codex`) holds everything. The runner reads `CODEX_HOME` from its own environment.
- `sessions/YYYY/MM/DD/rollout-<start time>-<session id>.jsonl`: one file per session, by the day it started, whatever
  folder it ran in. The session id is a UUID (v7 in recent versions).
- `session_index.jsonl`: `{ id, thread_name, updated_at }` per line, the title the Codex app shows. When an id appears more
  than once, the last line wins.
- Not read: `archived_sessions/`, the SQLite state files, logs, `auth.json` and the rest.

## Lines

Every line of a rollout file is `{ timestamp, type, payload }`.

| type | payload | Used for |
|---|---|---|
| `session_meta` (the first line) | `id`, `cwd`, `originator` (`codex_cli_rs`, `codex_vscode`, `Codex Desktop`, …), `source` (`cli`, `vscode`, `exec`, …), `cli_version`, `base_instructions`, … | The project (by `cwd`) and the origin |
| `response_item`, `payload.type: "message"` | `role`: `user` (`content: [{ type: "input_text", text }]`), `assistant` (`[{ type: "output_text", text }]`, with `phase` `commentary` or `final_answer`), `developer` | The conversation |
| `response_item`, other `payload.type` | `reasoning` (encrypted), `function_call`, `custom_tool_call`, their outputs, `additional_tools`, `configuration_update` | Skipped |
| `event_msg` | `task_started`, `token_count`, `item_completed`, `task_complete`, `turn_aborted`, …; older versions also `user_message` / `agent_message` with `message` | Only `user_message` / `agent_message`, when the file has no `response_item` messages |
| `turn_context`, `world_state`, `token_usage_record`, … | Settings, sandbox, usage | Skipped |

Codex puts its own context into `user` messages: they start with `<` (`<environment_context>`, `<user_instructions>`,
`<permissions>`, …) or with `# AGENTS.md instructions`. Those are skipped, so only what the user typed is shown. Developer
messages are skipped too.

## How the reader keeps it safe

- A session belongs to a project when its `cwd` is the project's folder or inside it (case-insensitive on Windows). The
  project names come from the runner's own allowlist, as for every other runner operation.
- Listing reads the first line of at most 5,000 rollout files, newest by start time, and the first and last 512 KB of the
  ones it lists. All of this is cached by file, modification time and size.
- Reading streams the file in 1 MB chunks. A line over 16 MB is skipped whole, and a line that is not a JSON object is
  ignored. Only the last 500 messages are kept, each cut at 20,000 characters.
- Where a session came from (`origin`): `app` when the originator names a desktop app, `vscode` for the VS Code extension,
  `sdk` for `exec`, and `cli` for the CLI.
