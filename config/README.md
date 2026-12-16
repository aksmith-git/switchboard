# Example configs

Switchboard reads its configs from `~/.switchboard/` on each machine. `npm run setup` writes them for you, with fresh
tokens and keys (see the comment at the top of scripts/setup.ts). These examples show what the files hold, for
reference or for setting things up by hand. JSON has no comments, so the fields are described here. Every config is
checked strictly when the service starts: an unknown key is an error.

Keep the real files private (`chmod 600`). They hold the runner tokens and the VAPID private key. Never commit them.

## `coordinator.json` (the hub only)

[coordinator.example.json](coordinator.example.json)

| Field | Meaning |
|---|---|
| `owner.name` | How Claude is told about you in the router's prompt, tool descriptions and approval messages, for example `"Sam"`. Leave it out and Claude is told "the user". |
| `listen` | Where the coordinator listens. Keep it on `127.0.0.1`, and reach it only through `tailscale serve --bg 7700`. |
| `access` | `"tailnet"` (the default): only the Tailscale logins in `allowedLogins`, through `tailscale serve`. `"local"`: no Tailscale and no logins; only a browser or script on this computer, at `http://127.0.0.1:<port>`, talking to the coordinator directly (requests forwarded by a proxy or `tailscale serve`, other host names and other sites' pages are refused). In local mode `listen` and every runner in `machines` must be on `127.0.0.1`. The first `npm run setup` writes `"local"`; `npm run setup -- tailnet` changes it. |
| `allowedLogins` | The Tailscale logins allowed into the app (the `Tailscale-User-Login` header that `tailscale serve` adds). At least one in tailnet mode; not used in local mode. |
| `machines` | One entry per machine: the runner's WebSocket address (`ws://127.0.0.1:7710` for the hub's own runner, `ws://<tailscale IPv4>:7710` for the others) and that runner's token. Machine names are 1–32 lower-case letters, digits and dashes. |
| `vapid` | The Web Push keys (`npx web-push generate-vapid-keys`) and the subject, which is the app's `https://` address. Without them, push notifications are off. |
| `router.machine` | Seeds the default router machine, once: the first time the coordinator starts with this version it is copied into Settings, and Settings (Defaults → The router → Default machine) rules after that. Left out, no default: the first machine that is usable. |
| `router.model`, `defaultModel`, `titleModel` | Model aliases (`haiku`, `sonnet`, `opus`, …) for the routers, for new tasks and for naming threads. |
| `router.projectIndexFile` | Optional. An absolute path to a text or Markdown file that tells the router which app each name or nickname means and where it lives (machine, project, folder, which copy is current, known ambiguities). Its text goes into the router's prompt, and the router is told to use it to pick the machine and project before starting a task, to ask you only when the index is ambiguous, and to propose a line to add when it learns a new nickname or location. The file is read each time a router starts (a router stops after `limits.idleStopMinutes` idle), so edits apply to the next router without restarting the coordinator. Only the first 40,000 characters are used; a longer file is cut, the router is told, and the coordinator logs it. A missing or unreadable file is logged and the router runs without it. The contents are never logged. Keep this file outside any repository: it is your own notes. Left out, there is no index. |
| `limits` | `maxTasksPerMachine` (4), `maxAutoHandoffs` (5), `maxChildTasks` (5: tasks one task may start with `start_task`, each after your OK; 0 turns it off), `maxTaskDepth` (2: how deep tasks started by tasks may nest), `idleStopMinutes` (30), `heldTaskHours` (24). |
| `dataDir`, `webDir`, `publicUrl`, `router.mcpUrl` | Overrides for the database folder, the built web app, the app address and the routers' MCP address. The defaults are normally right. |

## `runner.json` (every machine)

[runner.example.json](runner.example.json)

| Field | Meaning |
|---|---|
| `machine` | This machine's name. It must match its key in the coordinator's `machines`. |
| `listen` | On the hub, `127.0.0.1:7710`. Elsewhere, this machine's Tailscale IPv4 address with port 7710. Never `0.0.0.0`. |
| `token` | This runner's token. The coordinator sends the same token. Use at least 32 random characters. |
| `allowedCaller` | The hub's Tailscale machine name. Calls from any other machine are refused (checked with `tailscale whois`). A local-only setup has `"this-computer"` here: its runner listens on 127.0.0.1 only, so the name is never asked for. |
| `allowLocalhost` | `true` only on the hub, where the coordinator calls from the same machine. |
| `projects` | Named project folders: `"name": "folder"`. Claude only ever starts in a listed project. |
| `projectRoots` | Folders whose subfolders are all projects, each with a short `tag`. Keep them narrow. |
| `routerDir` | Hub only: where router sessions run (`~/.switchboard/routers`). |
| `claudePath`, `codexPath`, `tailscalePath` | Where Claude Code, the Codex CLI (GPT tasks) and the Tailscale CLI are. Left out, they are found automatically. |
| `claudeTokenKeychainItem` | macOS only: a login-Keychain item holding a `claude setup-token` token, for when the runner starts before you sign in. |
| `logFile` | Also write the runner's log to this file. Windows starts the runner with no console. |
| `shareRoots` | Folders besides a task's project, the temp folder and the always-allowed share folder (`<dataDir>/share`, `~/.switchboard/share`, created at start) that a task may share files from with the `share_file` tool, each share asked of you first. Default (`null`): your Downloads folder; `[]`: none. |
| `dataDir`, `lockPort` | Overrides for the runner's state folder and its single-instance lock port. |
