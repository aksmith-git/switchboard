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
  and carry on with them: **Continue as a copy** or **Resume here** (in place).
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

## Screenshots

<!-- Taken from a throwaway test instance with made-up machines, projects and chats, and no companion model. Keep
     them free of real hostnames, tailnet names, emails and project names. -->

**The desktop workbench**: a thread's router on the left, one of its tasks on the right.

![The Switchboard desktop app in dark mode. A sidebar lists threads and usage; the left pane is the router of the thread "Frost dates for the garden", which has started two tasks on two machines and reported on each; the right pane is one of those tasks, showing its tool calls and a summary of the finished work.](docs/screenshots/desktop.webp)

<table>
<tr>
<td width="38%" valign="top">

**On a phone**: the same thread's router.

![The Switchboard phone app in dark mode, showing the router of the thread "Frost dates for the garden": the two tasks it started, on the machines studio and workstation, and its messages about each.](docs/screenshots/phone.webp)

</td>
<td valign="top">

**An approval card**: a task asks before it runs a command.

![A task on the machine workstation asking "Allow Bash to run this?" for the command "npm install suncalc@1.9.0", with the buttons No, Yes and Always.](docs/screenshots/approval.webp)

**Import chats**: bring earlier Claude Code and Codex chats in as tasks.

![The Import chats screen for the project garden-planner on the machine studio, listing five earlier chats, each marked Codex or Claude Code, with checkboxes and an Import button.](docs/screenshots/import.webp)

</td>
</tr>
</table>

## Quick start

### Try it on one computer

You need **Node.js 24 or newer** and **[Claude Code](https://docs.claude.com/en/docs/claude-code/setup)**, signed in
(run `claude` once). A Mac or a Linux machine; Windows machines can be linked later as runners.

Download the latest package from [Releases](../../releases) and unpack it (or `git clone` this repository), then in
its folder:

```sh
npm run setup
```

That one command checks Node, Claude Code and Tailscale and says how to fix anything missing, writes a setup for this
computer only (in `~/.switchboard`, readable by you only), builds the web app if you cloned, starts Switchboard and
prints the address: **http://127.0.0.1:7700**. Open it in a browser on the same computer.

- Your projects are the folders in `~/switchboard-projects` (made for you). To choose, run the first setup as
  `npm run setup -- --project-root ~/code --owner "Sam"`: every folder in `~/code` becomes a project (keep it narrow),
  and Claude is told your name.
- To add folders you already work in, at any time: `npm run setup -- projects`, in a terminal on that machine. It
  lists the folders where you have used Claude Code (with how many sessions and when) and usual places for code such
  as `~/code`, and asks which to add as projects or as project roots (every folder inside becomes a project); you can
  also type a folder. It looks only in Claude Code's own session list and one level of a few folders in your home
  folder, ticks nothing for you, warns before your whole home folder or a disk, and refuses settings and key folders.
  It shows exactly what will change and writes `runner.json` only after you say yes, keeping a copy first; Ctrl-C
  changes nothing, and running it again adds no duplicates. It says when the runner needs a restart (it never restarts
  it). Your earlier chats in those folders are then in the app under **Recent sessions** and **Import chats**. Folders
  are chosen only on the machine: the app cannot add them.
- `Ctrl-C` stops it and `npm start` starts it again. `npm run setup -- service install` keeps it running at login
  (launchd on macOS, `systemctl --user` on Linux).
- Running `npm run setup` again is safe: it never replaces your configs or your data.
- This try-out needs no Tailscale and answers only this computer: it refuses other machines, anything that comes
  through a proxy (including `tailscale serve`), and pages from other web sites. Use it on a computer only you use.
- Already have projects and Claude Code sessions? See
  [Carry on with work you already started](docs/continue-existing-work.md).

### Use it from your phone and other machines

Switchboard uses [Tailscale](https://tailscale.com) as its sign-in and its private network: the app lets in only the
Tailscale logins you list, each runner checks that the caller is your hub, and nothing listens on a public address.
Install Tailscale on this computer (the **hub**, best one that is always on) and on your phone, all in the same tailnet,
and turn on [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) (admin console → DNS → HTTPS
Certificates). Then:

```sh
npm run setup -- tailnet            # this computer becomes the hub; lets in your own Tailscale login
tailscale serve --bg 7700           # the app, on your tailnet only (never use funnel)
npm run setup -- service install    # (re)start at login
```

Open `https://<hub>.<tailnet>.ts.net` on your phone, then add it to the home screen:

- **iPhone and iPad:** in Safari, Share → **Add to Home Screen**. Open it from the home screen and turn on
  notifications in its Settings (iOS allows web push only for home-screen apps).
- **Android:** in Chrome, the menu → **Install app** (or **Add to Home screen**), then allow notifications.
- **Desktop:** the install button in the address bar, or just a tab.

Other private networks (a LAN, WireGuard, a reverse proxy with its own login) are **not supported yet**: they would need
another way to know who is calling. Please don't put Switchboard behind one by hand.

### Add a machine

Each extra machine (macOS, Linux or Windows) needs Node 24, Claude Code signed in, and Tailscale. On the hub:

```sh
npm run setup -- add-machine laptop                   # --host <tailscale name> if it differs
tailscale file cp ~/.switchboard/join-laptop.json laptop:
npm run setup -- service install                      # restarts the hub so it connects
```

On the new machine, in an unpacked package (or a clone):

```sh
npm run setup -- join --file <path to join-laptop.json> --project-root ~/code
npm run setup -- service install
```

Then delete both copies of the join file (it holds that machine's token). `npm run setup -- doctor` on any machine
checks everything and says what to fix.

### Upgrade

Update every machine to the same version: the hub and its runners talk a versioned protocol.

- **From a package:** unpack the new version into a new folder, stop the old one (`Ctrl-C`, or
  `npm run setup -- service remove` in the old folder), then in the new folder run `npm run setup` and, if you use the
  service, `npm run setup -- service install`. Delete the old folder. Your configs and data stay in `~/.switchboard`.
- **From a clone:** `git pull`, then `npm run setup` (it installs packages and rebuilds what changed) and
  `npm run setup -- service install` to restart the service.

The database is upgraded when the coordinator starts; [docs/notes/deploy.md](docs/notes/deploy.md#updating) shows how to
back it up first.

**Update notice.** About once a day the hub asks GitHub for Switchboard's latest release. When it is newer than the
version the hub runs, Home and **Settings → Updates** say so, name any machine whose runner is older, and link to the
release and to these steps. A dot on the Settings link (the gear on a desktop) points you there, and clears once
Settings has shown you that release on that device. The request is anonymous: no sign-in, and nothing about you, your machines or your projects.
Offline or rate limited, it quietly tries again later. It only tells you: nothing is downloaded, installed or restarted.
To turn it off, switch off **Settings → Updates → Check for updates**; the hub then makes no request at all. It is on by
default, and the first check waits five minutes after the hub starts, so you can turn it off before then.

**Recent changes.** Under that switch, **Settings → Updates** lists what changed lately in the Switchboard you are
running, newest first: the last 30 changes, a dated line each. The list is made when the web app is built, from the
commit history of the folder it is built in (a release package carries its own), so it shows after a `git pull` and
rebuild as well as after a new release. Nothing is fetched for it, and the switch above does not affect it. In a clone
with your own commits, their first lines show there too.

### Uninstall

```sh
npm run setup -- service remove     # in Switchboard's folder, on each machine
tailscale serve reset               # on the hub, if you used the tailnet
```

Then delete Switchboard's folder and `~/.switchboard` (your configs, tokens, keys and the database; on Windows
`%USERPROFILE%\.switchboard`). `~/switchboard-projects` holds your own projects: keep it or delete it as you like.

More: running releases on a Mac hub, every config option, and a manual setup in
[docs/notes/deploy.md](docs/notes/deploy.md) and [config/README.md](config/README.md). How changes and releases are made:
[docs/notes/workflow.md](docs/notes/workflow.md).

## Using it

- Start a thread and just say what you want: "run the tests in my-app on the laptop and fix anything that fails".
  The router starts tasks, and they open as tabs.
- Write `@machine …` to skip the router, `@machine/project …` to pick the project too, and `!` after the machine name
  for Bypass mode.
- Approve, deny or "always allow" from the cards (or the notification). Stop, resume, or change a task's mode, model
  and effort from its menu.
- Pick up an existing Claude Code session from **Recent sessions**, or bring in several (Codex's too) with **Import chats**.
  [Carry on with work you already started](docs/continue-existing-work.md) walks through it.

## Security

Switchboard gives whoever can use the app the power to run Claude Code, and so arbitrary commands, on every linked
machine. Its security rests on keeping that set of people to exactly you.

**What protects you**

- The coordinator listens on `127.0.0.1` only, and is reachable only through `tailscale serve` on your tailnet.
- Only the Tailscale logins in `allowedLogins` get in.
- The one-computer try-out (`"access": "local"`) has no logins: it lets in only direct requests from the same
  computer, and refuses other machines, anything forwarded by a proxy or `tailscale serve`, other host names and pages
  from other web sites. As with the hub, any program on that computer can reach `127.0.0.1`, so use it on a computer
  only you use.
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

- **In the app:** a machine that is not online has its own help in **Settings → Machines** (the status bar's machine
  dot and the Home card lead there): what its state means, what the hub knows, what to check, and the commands for
  that machine's system, each with a Copy button. It only explains: it never starts or changes anything. An offline
  machine cannot report anything, so its help lists what to check rather than guessing a cause.
- **`npm run setup -- doctor`** on any machine checks Node, Claude Code and its sign-in, Tailscale and the configs,
  and says what to fix.
- **"Already listening on 127.0.0.1:7700":** Switchboard is already running (perhaps as the service). `--port` on the first
  setup picks another port.
- **A machine shows offline:** check that its runner is running (see the service section of
  [docs/notes/deploy.md](docs/notes/deploy.md)), that Tailscale is up on both ends, and that the hub's
  `coordinator.json` has the machine's current Tailscale address.
- **"Needs login":** run `claude` once on that machine and sign in.
- **No notifications on iPhone:** they work only from the home-screen app, after you allow them in its Settings.
- **"Incompatible" runner:** the hub was updated with a new protocol; update and restart that machine's runner.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: `npm ci`, then `npm run typecheck`, `npm run lint`, `npm test`, and
`npm run test:e2e` for the browser tests. Tests never start the real Claude. `npm run package` builds the release
package locally and `npm run package:test` installs and starts it in a temporary folder
([docs/notes/workflow.md](docs/notes/workflow.md#releases-and-tags)).

## Status

Switchboard is a personal project shared as-is, under the [MIT licence](LICENSE). It works day to day, but expect
rough edges, and expect the protocol between the hub and runners to change between versions (update them together).
Issues and pull requests are welcome.

Switchboard is not affiliated with or endorsed by Anthropic or Tailscale. Claude and Claude Code are trademarks of
Anthropic.
