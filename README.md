# Switchboard

**A free, open-source harness for Claude Code that links as many of your computers as you like and drives them all
from one phone-friendly app.**

Put a small runner on each machine you work on (a desktop, a laptop, a home server, a build box), link them over
[Tailscale](https://tailscale.com), and open one web app on your phone or any browser. From there you start, watch,
approve and steer Claude Code sessions on every machine. Each conversation has a router agent that picks the machine
and project, starts the work, and chains tasks across machines, with everything reported back in one thread.

It is your own Claude Code with your own sign-in, CLAUDE.md, MCP servers and hooks, running on your own machines.
Switchboard just connects them and puts them in your pocket.

> [!WARNING]
> **Switchboard is remote code execution by design.** Anyone who can open your Switchboard app can make Claude Code
> run commands on every linked machine, including in Bypass mode where nothing asks first. Install it only on machines
> you own, keep it on your private tailnet, and read [Security](#security) before you start.

## Features

- **One thread, many machines.** Each thread has a router that starts tasks on the right machine and project, follows
  their progress, and hands work from one machine to the next with a short brief.
- **Direct sends.** `@laptop …` or `@laptop/my-app …` skips the router and talks to a machine (and project) directly;
  `@laptop! …` asks for Bypass mode, after a confirmation.
- **Approvals from your phone.** Permission requests, Claude's questions and plans arrive as cards you can answer with
  a tap, with Web Push notifications. Pushes stay quiet while you are using the app on any device.
- **Live transcripts.** Streaming output, tool calls with diffs, subagents, a task tree, and tabs for the router and
  each task. The app catches up after a dropped connection without losing anything.
- **Existing sessions.** Browse the Claude Code sessions already on each machine (including ones started in an IDE)
  and continue or fork them.
- **Import chats.** Bring earlier chats from Claude Code (CLI or VS Code) or Codex into a thread, newest first and
  searchable. The earlier conversation shows in the task, and nothing runs until you reply: Claude chats continue as a
  fork, Codex chats continue as a Claude task given the conversation. The original files are never changed.
- **Attachments.** Send files and photos to the router or a task; photos are shrunk on the phone before upload.
- **Files from Claude.** A task can hand you a file it made (a report, an image, an export) with its `share_file` tool: a
  card with Open and Download appears in the chat. The file stays on its machine and is streamed when you tap it, behind
  your Tailscale login and an unguessable link that expires after 7 days; HTML opens sandboxed, with no scripts. Files in the project, the temp folder or the share folder (`~/.switchboard/share` on each machine, created for you: drop a file there and Claude can always hand it over) go at once; one from your Downloads folder asks you first. Ask the router for a file or a download link and it asks the task that has it to share it, then points you to that task's tab.
- **Slash commands, model and effort pickers**, per task.
- **Usage meters** for your plan's 5-hour and weekly limits, read from Claude's own output at no extra cost.
- **Thread housekeeping:** pin, group, sort, rename, archive and delete threads, one at a time or in bulk, plus a
  command palette and keyboard shortcuts on desktop.
- **Works everywhere.** A home-screen app on iPhone and Android, a split-pane workbench on tablets and desktops,
  light and dark themes. Runners work on macOS, Linux and Windows; the hub runs on macOS or Linux.
- **Survives restarts.** Tasks keep running when the coordinator restarts or your phone goes offline; interrupted
  tasks can be resumed.

## How it works

```mermaid
flowchart LR
  subgraph clients["Your devices"]
    phone["Phone<br/>(home-screen app)"]
    browser["Desktop browser"]
  end
  subgraph hub["Hub (always-on Mac or Linux box)"]
    serve["tailscale serve<br/>HTTPS, tailnet only"]
    coord["Coordinator<br/>127.0.0.1:7700<br/>SQLite · router MCP · Web Push"]
    hubrunner["Runner<br/>hosts the routers"]
  end
  subgraph machines["Your other machines"]
    r1["Runner (laptop)"]
    r2["Runner (desktop)"]
  end
  phone -- "HTTPS + WebSocket" --> serve
  browser -- "HTTPS + WebSocket" --> serve
  serve --> coord
  coord -- "WebSocket" --> hubrunner
  coord -- "WebSocket over Tailscale<br/>token + tailscale whois" --> r1
  coord -- "WebSocket over Tailscale" --> r2
  hubrunner --> c0["claude"]
  r1 --> c1["claude"]
  r2 --> c2["claude"]
```

- **The hub** is one always-on machine. It runs the **coordinator** (the web app, the API, the database, the routers'
  tools, push notifications) and a **runner**. The coordinator listens only on `127.0.0.1` and is published to your
  tailnet with `tailscale serve`.
- **Every machine** (the hub included) runs a **runner**, which starts and holds `claude` processes in the project
  folders its own config allows, and relays their output.
- **The router** for each thread is a Claude Code session with no built-in tools, only Switchboard's: all real work
  happens in tasks you can see.

More detail: [docs/architecture.md](docs/architecture.md).

## Requirements

- **Node.js 24 or newer** on every machine.
- **Claude Code**, installed and signed in on every machine, with your own subscription or API key. Switchboard uses
  whatever account each machine's `claude` is signed in to.
- **Tailscale** on every machine and on your phone, all in the same tailnet, with
  [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) turned on (admin console → DNS → HTTPS
  Certificates). Service workers, push notifications and the home-screen app need HTTPS.
- **git**, to clone this repository.

### Why Tailscale is required

In this version Tailscale is the authentication layer, not just the network:

- the coordinator lets in only the Tailscale logins you list, using the identity header `tailscale serve` adds;
- each runner checks that the caller is your hub, with `tailscale whois`, in addition to a per-machine token;
- nothing listens on a public interface and no ports are opened on your router.

Other private networks (WireGuard, ZeroTier, a LAN, a reverse proxy with its own login) are **not supported yet**,
because they would need a different way to identify callers. Please don't put Switchboard behind one by hand.

## Quick start

### 1. Set up the hub

Pick an always-on Mac or Linux machine. With Node, Claude Code (signed in) and Tailscale installed:

```sh
git clone https://github.com/<owner>/switchboard.git && cd switchboard
npm ci
npm run build:web
node scripts/setup.ts hub --owner "Sam" --project-root ~/code
tailscale serve --bg 7700
node scripts/setup.ts service install
node scripts/setup.ts doctor
```

- `--owner` is the name Claude uses for you (left out, "the user").
- `--project-root ~/code` makes every folder inside `~/code` a project. Use `--project name=folder` to add a single
  folder. Keep roots narrow: Claude can be started in any project they contain.
- `setup.ts hub` writes `~/.switchboard/coordinator.json` and `runner.json` (readable by you only) with fresh tokens
  and push keys, and lets in the hub's own Tailscale login (`--login` adds more). It never prints a token or key.
- `service install` starts Switchboard at login: LaunchAgents on macOS, `systemctl --user` units on Linux.

Now open `https://<hub>.<tailnet>.ts.net` in a browser on your tailnet.

### 2. Add a machine

On the hub:

```sh
node scripts/setup.ts add-machine laptop                 # --host <tailscale name> if it differs
tailscale file cp ~/.switchboard/join-laptop.json laptop:
node scripts/setup.ts service install                    # restarts the coordinator so it connects
```

On the new machine (macOS, Linux or Windows), with Node, Claude Code (signed in) and Tailscale installed:

```sh
git clone https://github.com/<owner>/switchboard.git && cd switchboard
npm ci
node scripts/setup.ts join --file <path to join-laptop.json> --project-root ~/code
node scripts/setup.ts service install
node scripts/setup.ts doctor
```

Delete both copies of the join file afterwards: it holds that machine's token. Repeat for as many machines as you
like.

### 3. Install the app on your phone

Make sure Tailscale is connected on the phone, then open `https://<hub>.<tailnet>.ts.net`.

- **iPhone and iPad:** in Safari, tap Share → **Add to Home Screen**. Open Switchboard from the home screen, then turn
  on notifications in its Settings (iOS allows web push only for home-screen apps).
- **Android:** in Chrome, open the menu → **Install app** (or **Add to Home screen**), then allow notifications.
- **Desktop:** use the install button in the address bar, or just keep a tab open.

Updating, removing, running releases on a Mac hub, and every config option: [docs/notes/deploy.md](docs/notes/deploy.md). How changes are made and published: [docs/notes/workflow.md](docs/notes/workflow.md)
and [config/README.md](config/README.md).

## Using it

- Start a thread and just say what you want: "run the tests in my-app on the laptop and fix anything that fails".
  The router starts tasks, and they open as tabs.
- Write `@machine …` to skip the router, `@machine/project …` to pick the project too, and `!` after the machine name
  for Bypass mode.
- Approve, deny or "always allow" from the cards (or the notification). Stop, resume, or change a task's mode, model
  and effort from its menu.
- Pick up an existing Claude Code session from **Recent sessions**, or bring in several (Codex's too) with **Import chats**.

## Security

Switchboard gives whoever can use the app the power to run Claude Code, and so arbitrary commands, on every linked
machine. Its security rests on keeping that set of people to exactly you.

**What protects you**

- The coordinator listens on `127.0.0.1` only, and is reachable only through `tailscale serve` on your tailnet.
- Only the Tailscale logins in `allowedLogins` get in.
- Each runner needs its own random 256-bit token **and** a Tailscale identity match with the hub.
- Runners start `claude` only in project folders listed in their own config, and never accept raw command-line
  arguments or paths from the network.
- Claude Code's own permission system stays on: the default **Auto** mode sends anything it does not approve itself
  to you as an approval card. **Bypass** is per task, needs a confirmation, and is written to the audit log.
- Configs are created readable by you only, and nothing logs tokens or the content of Claude's output.
- Push notifications go through your browser vendor's push service, encrypted, with a title and a short summary only.

**Do not**

- **Never use `tailscale funnel`** or any other way of putting the app on the public internet.
- Never bind a runner to `0.0.0.0` or a public address, or forward its port.
- Never share your tailnet (or your hub) with anyone you would not hand a shell on all your machines. Tailscale ACLs
  can limit port 7710 on your machines to the hub only.
- Don't make your home folder or a whole drive a project root. Keep project roots to the folders you want Claude in.
- Don't commit or share `~/.switchboard/`: it holds the tokens and push keys.

Remember that Claude Code itself can make mistakes and can be steered by what it reads (a README, a web page, an
issue). Auto mode and approvals reduce that risk; Bypass removes them. Use Bypass only for work you would let run
unattended on that machine.

Found a vulnerability? Please report it privately: see [SECURITY.md](SECURITY.md).

## The companion

On desktop-sized windows the app can show a small animated companion in the sidebar that reacts to what your tasks are
doing. The model is **not included** in this repository. Without it the companion simply does not appear, and nothing
else changes.

To add one, put a rigged, animated binary glTF at `packages/web/public/companion/cat.glb` before `npm run build:web`.
It needs the animation clips the companion plays: see `STATE_CLIPS`, `EMOTES` and `FEED_SEQUENCE` in
`packages/web/src/companion/companionState.ts`, plus `Blink`, `AlertHold` and `SadHold`
(`packages/web/test/companionModel.test.ts` checks a model has them). The file is gitignored. Only use a model you
have the rights to.

To keep a custom model across checkouts and deploys without ever committing it, use the **private assets overlay**: see
[docs/notes/deploy.md](docs/notes/deploy.md#private-assets-overlay).

## Troubleshooting

- **`node scripts/setup.ts doctor`** on any machine checks Node, Claude Code and its sign-in, Tailscale and the configs,
  and says what to fix.
- **A machine shows offline:** check that its runner is running (see the service section of
  [docs/notes/deploy.md](docs/notes/deploy.md)), that Tailscale is up on both ends, and that the hub's
  `coordinator.json` has the machine's current Tailscale address.
- **"Needs login":** run `claude` once on that machine and sign in.
- **No notifications on iPhone:** they work only from the home-screen app, after you allow them in its Settings.
- **"Incompatible" runner:** the hub was updated with a new protocol; update and restart that machine's runner.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: `npm ci`, then `npm run typecheck`, `npm run lint`, `npm test`, and
`npm run test:e2e` for the browser tests. Tests never start the real Claude.

## Status

Switchboard is a personal project shared as-is, under the [MIT licence](LICENSE). It works day to day, but expect
rough edges, and expect the protocol between the hub and runners to change between versions (update them together).
Issues and pull requests are welcome.

Switchboard is not affiliated with or endorsed by Anthropic or Tailscale. Claude and Claude Code are trademarks of
Anthropic.
