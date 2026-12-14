# Running Switchboard

How to install Switchboard on your machines, and how to update, check and remove it.

## The shape of it

- **The hub** is one always-on machine (a Mac or Linux box). It runs the **coordinator** (the web app, the API, the
  database, Web Push) and a **runner** that also hosts the routers. The coordinator listens on `127.0.0.1:7700` and
  is published to your tailnet only, with `tailscale serve`.
- **Every other machine** (Mac, Linux or Windows) runs a **runner**. It listens on its Tailscale address, port 7710,
  and lets in only the hub: it checks the caller with `tailscale whois` and a per-machine token.
- Each runner starts `claude` only in the project folders its own config lists.

Requirements on every machine: Node 24 or newer, Claude Code signed in, and Tailscale. Turn on HTTPS certificates for
the tailnet (admin console → DNS → HTTPS Certificates) before `tailscale serve`. Service workers, push and the
home-screen app need HTTPS.

## First install

On the hub:

```
git clone <this repo> switchboard && cd switchboard && npm ci && npm run build:web
node scripts/setup.ts hub --owner "Sam" --project-root ~/code
tailscale serve --bg 7700
node scripts/setup.ts service install
node scripts/setup.ts doctor
```

`--owner` is how Claude is told about you (left out, "the user"). `--project-root` makes every subfolder of a folder a
project; `--project name=folder` adds one folder. Then open `https://<hub>.<tailnet>.ts.net` on your phone. On an
iPhone, use Safari → Share → Add to Home Screen, then allow notifications in the app's Settings. On a desktop, use the
install button in the browser's address bar.

To add a machine, run this on the hub:

```
node scripts/setup.ts add-machine laptop          # --host <tailscale name> if it differs from the name
tailscale file cp ~/.switchboard/join-laptop.json laptop:
```

Then on the new machine:

```
git clone <this repo> switchboard && cd switchboard && npm ci
node scripts/setup.ts join --file <the join file> --project-root ~/code
node scripts/setup.ts service install
```

Delete both copies of the join file afterwards (it holds the machine's token). Restart the hub's coordinator so it
connects to the new machine (`node scripts/setup.ts service install` on the hub restarts it).

`service install` starts Switchboard at login from the clone it is run in:
- **macOS**: LaunchAgents `dev.switchboard.coordinator` and `dev.switchboard.runner`, logging to `~/Library/Logs/Switchboard/`.
- **Linux**: `systemctl --user` units `switchboard-coordinator` and `switchboard-runner` (`journalctl --user -u …`).
  To start them at boot rather than at login, run `sudo loginctl enable-linger $USER`.
- **Windows**: a Startup-folder shortcut and a backup logon task, both called `Switchboard runner`, logging to
  `%USERPROFILE%\.switchboard\logs\runner.log`. Windows runs only a runner, not the hub.

The configs are described in [config/README.md](../../config/README.md).

## Updating

**From a clone** (the default after `setup.ts`): `git pull`, `npm ci`, `npm run build:web` on the hub, then restart
the services (`node scripts/setup.ts service install`).

**As releases on a Mac hub** (optional): `scripts/deploy.ts` copies the committed HEAD, plus the built web app, to
`~/Switchboard/releases/<UTC time>-<commit>/`, points `~/Switchboard/current` at it, and restarts the coordinator.

```
npm run deploy -- --local                     # on the hub
npm run deploy                                # from another machine, over SSH: deploy.json {"hub": "user@address"}
npm run deploy -- --restart-runner            # also restart the hub runner
node ~/Switchboard/current/scripts/mac/install-agents.ts    # once, after the first release
```

The hub runner restarts by itself only when `PROTOCOL_VERSION` changes. Restarting a runner ends its running Claude
processes: their tasks become Interrupted, and Resume continues them. Deploy when nothing important is running. The five
newest releases are kept, plus the one the runner runs. The LaunchAgent label prefix is `dev.switchboard` unless
deploy.json's `launchdLabelPrefix` names another. The prefix in use is kept in `~/Switchboard/label-prefix`.

**When `PROTOCOL_VERSION` changes**, update the hub, then restart every other machine's runner. Until then those show as
"incompatible". The coordinator retries every 30 s.

**Database upgrades** happen when the coordinator starts. Back up first:

```
cd ~/.switchboard && mkdir -p backups && sqlite3 coordinator.db ".backup backups/coordinator-$(date +%Y%m%d-%H%M%S).db"
```

## Private assets overlay

Some assets belong to one installation and must never be committed: for example a custom companion model
(`companion/cat.glb`, see the README). The overlay keeps them in a folder outside the repository and applies them to
every build, so any checkout, worktree or fresh clone builds and deploys the same files.

- **Where:** `~/.switchboard/private/overlay/` by default. Change it with `"privateOverlay": "<path>"` in
  `~/.switchboard/deploy.json`, or the `SWITCHBOARD_OVERLAY_DIR` environment variable (which wins). `~` is the home folder.
- **Layout:** the same as `packages/web/public`. `<overlay>/companion/cat.glb` becomes `public/companion/cat.glb`.
  Dot files and symbolic links are skipped. An overlay folder inside the repository is refused.
- **When:** `npm run build:web` (so `npm run deploy`, `npm run test:e2e` and local builds) runs
  `scripts/apply-overlay.ts` first. It prints each file it copied with its SHA-256. If the folder does not exist it
  prints a loud warning and carries on: the app builds and runs with the public defaults (without a companion model,
  no companion).
- **Check after a deploy:** `npm run deploy` compares the SHA-256 of every overlay file with the copy in the hub's
  `~/Switchboard/current/packages/web/dist/` (the folder the coordinator serves) and fails on a mismatch. It warns when
  the overlay is empty or absent.
- **Never committed:** `.gitignore` covers `*.glb`, `*.gltf` and overlay folders; `npm run release:check` (the pre-push
  hook) refuses any `.glb`/`.gltf` or overlay path in a commit or in `--tree`, and `.gitleaks.toml` flags them too.
- **Updating an asset:** replace the file in the overlay, then deploy. Keep a dated copy of the old one somewhere
  outside the repository if you may want it back.

## Check

```
node scripts/setup.ts doctor                  # on any machine: Node, Claude, Tailscale, the configs
npm run test:live:deploy                      # through the app address (deploy.json "app"): machines, versions, projects
npm run test:live:deploy -- --task            # also one haiku turn on each machine (a few cents), in the thread "Deploy check"
node scripts/live-check.ts --local [--task]   # on the hub, straight to 127.0.0.1
```

## Change a setting or a project

Edit the machine's `~/.switchboard/runner.json`, then restart its runner. Its allowlist is the `projects` map
(name → folder) plus `projectRoots`:
- Every folder in each root is a project, except folders starting with `_` or `.`.
- Names are slugs of the folder names. A collision adds the root's tag.
- Names are saved in `project-names.json` in the runner's data folder, so a name keeps its folder.
- New folders show up within 30 s, with no restart needed.

Coordinator settings live in `~/.switchboard/coordinator.json` on the hub. Restart the coordinator after changing them.
On a Mac, keep projects out of `~/Documents`, `~/Desktop` and `~/Downloads`: macOS privacy prompts would hang a
background Claude.

**Which Claude account a machine uses**: Settings → Claude accounts shows it for each machine, and Switch account… signs it in again from the app (the machine runs `claude auth login`; you open the address on any device, sign in and paste the code back). A long-lived token from `claude-runner-token` (below) overrides Claude's own sign-in and names nobody, so on a runner set up with one the app says "A saved runner token"; signing in from the app makes the runner stop using the token from then on (remembered in `<dataDir>/account.json`; delete that file and restart the runner to use the token again). Claude already running keeps the account it started with. A runner started before this feature reports no account until it is updated and restarted.

**Unattended Claude on a Mac**: a LaunchAgent can read the login Keychain, so Claude's own sign-in usually works. For a
long-lived token instead, run `claude setup-token` and then `security add-generic-password -U -s claude-runner-token
-a "$USER" -w '<token>'`. Then set `"claudeTokenKeychainItem": "claude-runner-token"` in runner.json and restart the
runner. With FileVault on, nothing runs after a power cut until someone signs in.

## Remove

- **Any machine:** `node scripts/setup.ts service remove`, then delete `~/.switchboard` if the data should go too.
- **The hub:** also `tailscale serve reset`.
- **A release-based Mac hub:** use `node ~/Switchboard/current/scripts/mac/install-agents.ts --uninstall` and delete
  `~/Switchboard`.
