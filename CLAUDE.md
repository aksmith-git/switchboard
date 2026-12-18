# Switchboard

One chat window on your phone (or a desktop browser) drives Claude Code on any number of your machines over Tailscale.
A coordinator on one always-on machine (the hub) routes work; a runner on each machine starts and holds `claude`
processes. Architecture: docs/architecture.md. Installing and running it: docs/notes/deploy.md. Public docs: README.md,
CONTRIBUTING.md, SECURITY.md. Machine-specific notes for your own setup go in CLAUDE.local.md (not committed).

Private notes live outside the tracked tree, in `.private/` (gitignored, its own local git repo): the original design
spec and build plans (plans 1–9, which the "plan N", "D12", "HANDOFF-B" and "spec section N" references in comments
point to), the design handoffs and mock-ups. New plans and specs written for this repo go in `.private/plans/` and
`.private/specs/`, unless they are generic docs meant for docs/. A clone without `.private/` works fine.

## Layout
- packages/protocol: message schemas shared by runner, coordinator and web (zod, strict objects).
- packages/runner: config, project allowlist, Claude locator, command line, output log, process manager, session
  scanner, project roots (src/projects.ts: folders under projectRoots become projects, names saved in
  project-names.json), machine stats, auth, HTTP + WebSocket server, the one-runner lock, caffeinate on macOS, the
  Keychain token, the Codex session reader (src/codexSessions.ts, read only, for importing; src/jsonLines.ts: bounded
  line reading of session files), the Claude account (src/account.ts: which account the runner's Claudes use, `claude auth login` driven from the app), the log file, uploads (src/uploads.ts: PUT /uploads writes into <project>/.switchboard/uploads),
  thread titles (src/titles.ts: the `title` op, one tool-less haiku turn)
  (src/main.ts starts it: `node packages/runner/src/main.ts [config path]`).
- packages/coordinator: SQLite store, runner links, Claude control-protocol driver, task states, approvals, Web Push,
  usage, presence (src/presence.ts: while Switchboard is in use on any device, phone included, no pushes go out), the
  update notice (src/updates.ts: an anonymous daily look at GitHub's latest release, Settings' updateCheck turns it off,
  GET /api/update; web: updateNotice.ts, components/UpdateNotice.tsx; it never installs anything), thread
  titles (src/titles.ts: after a thread's first message, a runner asks haiku for a short title in the background), REST
  API and `/ws` behind the `tailscale serve` login header (or, with `"access": "local"`, the one-computer try-out:
  only direct requests from this computer, src/api/auth.ts `checkLocal`; config.ts keeps it all on loopback), the per-thread router (src/router/: prefix parsing, the router
  service, its MCP server at `/mcp` and tools, handoff briefs), the task MCP server at `/mcp/task` (src/tasks/tools.ts:
  a task renames itself or its thread, hands a file to the user with `share_file`: src/shares/, served at
  `/api/files/:id` from the runner's src/shares.ts, or starts another task in its thread with `start_task` after the
  user approves a card, then reads it with `child_task_result`), the client header (src/api/server.ts `requester`:
  threads and tasks made through the API without the web app's `X-Switchboard-Client: web` are labelled as started by
  a script; a label, not a boundary), existing sessions, uploads
  (src/uploads/: kept per thread, copied into a task's project through the runner, blocks for Claude) (src/main.ts:
  `node packages/coordinator/src/main.ts [config path]`). API contract: docs/notes/api.md. It also serves the built
  web app from packages/web/dist.
- packages/web: the React 19 + Vite web app (the only package with a build step). Since plan 6 it is the
  "Workbench" design (direction B): a thread is a workspace whose tabs are the Router and its tasks, with a
  thread/task tree and a status bar (design and build decisions D1–D16: plan 6, in .private/).
  - **Import chats** (`/import`): importSessions.ts (pure) and components/pages/ImportPage.tsx; the coordinator's
    SessionService.import (src/sessions.ts) makes resting tasks with the earlier messages as their first events
    (docs/notes/api.md "Importing chats", docs/notes/codex-sessions.md; e2e/import.spec.ts).
  - **Plan 9**: attachments (the paperclip, chips, attachments.ts;
    Attachments.tsx, shrinkImage.ts; e2e/attachments.spec.ts).
  - **Plan 8** added bulk thread actions (BulkActions.tsx, bulk.ts) and the
    slash command menu (SlashMenu, slash.ts; the coordinator keeps each task's commands from Claude's commands_changed).
  - **Plan 7** (P1–P11) added:
    - archiving, deleting, pinning, grouping, sorting and renaming threads (later: the user's groups and their order,
      and manual thread order, kept on the coordinator: `thread_groups` table, `threads.position`; drag by the grip
      (useReorder.ts, reorder.ts) or Move up / Move down in the menus);
    - model and effort pickers;
    - the project picker;
    - the data-dense status bar (statusFit, metrics, monitor);
    - the Home dashboard;
    - the bigger menus (Menu.tsx submenus, actions.tsx);
    - the Settings sections;
    - the command palette.
  - **Logic:** pure modules in src/*.ts, each tested in test/. Among them: route, tabs, tree, threadOrder, glyphs,
    layout, panes, prefs, expanded, transcript, tools, diff, needs, offline, decisions, store, sync, precache, shell,
    modelEffort, projects, palette, statusFit, metrics, settingsData, taskMenu, clipboard, presence, machineHelp
    (a machine's help while it is not online, in Settings → Machines: components/MachineHelp.tsx; words only, no
    actions; e2e/machineHelp.spec.ts), changes (Recent changes in Settings → Updates, issue #21: the last commit
    subjects, one line per merged branch, compiled into the app when it is built: vite.config.ts `__SB_CHANGES__`,
    scripts/package.ts hands the list to a release package's build; components/RecentChanges.tsx;
    e2e/recentChanges.spec.ts), links
    (links in chat open outside the app: the document click listener, the iOS hand-over to Safari, and in the app
    installed on a Windows PC, POST /api/open-url so the runner there opens them in the default browser), viewer
    (attachments open in the file viewer over the app, components/Viewer.tsx: Close, Escape, Back and swipes close it;
    Open in Safari, Share, Download; e2e/viewer.spec.ts).
  - **Prefs:** each setting has one Pref, in ui.ts. Two components never define their own Pref on the same
    localStorage key; when plan 7's work packages did, the merge had to unify them.
  - **React:** src/components and src/App.tsx. The cat is in src/companion/ (three.js in a lazy chunk that phones
    never load). Its model, public/companion/cat.glb, is **not in the repo** (gitignored; supply your own, README
    "The companion"). vite.config.ts sets __SB_CAT_MODEL__ from whether the file exists (companion/model.ts): without
    it App shows no cat, Settings has no Cat test link, and the model tests and e2e/companion + e2e/catTest skip.
    `npm run build:web` first copies the private assets overlay (scripts/apply-overlay.ts, packages/deploy/src/overlay.ts;
    docs/notes/deploy.md) over public/, and the release check blocks any .glb/.gltf or overlay path.
    Never commit a model or any image of a copyrighted character.
  - **The cat test page** `/cat-test` (Settings → Appearance → Cat test): main.tsx shows it instead of App. A button
    per state row, clip, blink and transition (catTest.ts, tested in catTest.test.ts against the model), played by
    the real CompanionView, with speed, size, loop/hold, theme and notes kept in localStorage (CatTest.tsx;
    e2e/catTest.spec.ts). CatScene's timeScale/replay/blink props exist only for it.
  - **Styles:** src/styles. tokens.css holds the design's `--sb-*` tokens; base, shell, content, conversation and
    pages hold the rest.
  - **public/:** the manifest, the service worker and the icons.
  - **e2e:** Playwright tests in e2e/ run against scripts/e2e-server.ts (two test runners with the fake Claude and a
    coordinator, with two sessions seeded). They include axe accessibility checks (a11y.spec.ts) and the cat
    (companion.spec.ts, WebGL through SwiftShader; skipped without a model).
  - **The home-screen shell** follows these iOS rules (spec section 8, "Home-screen app"):
    - no status-bar-style meta;
    - theme-color = --sb-bg, painted on every top bar;
    - the top inset only through --top-inset.
  - **The build:** vite.config.ts writes the build's file list and version into dist/sw.js. It fails if three.js
    would load at start-up.
  - **Head and manifest changes:** changing index.html or the manifest means deleting and re-adding the home-screen
    icon. A new icon design also bumps the `?v=N` on every icon URL (index.html, manifest, sw.js).
- packages/deploy: pure deployment logic with tests: the configs of a hub and its machines (configs.ts), the Mac
  LaunchAgents (launchd.ts), the Linux systemd user units (systemd.ts), the Windows start-up shortcut and logon task
  (pcStartup.ts), the release check's scanning (releaseCheck.ts; scripts/release-check.ts runs it), the one-command
  setup's helpers (quickstart.ts; localConfigs/tailnetConfigs in configs.ts), the release package's rules
  (releasePackage.ts: version vs tag, what must never be in it, checksums, notes).
- config/: example configs, described in config/README.md (a test checks they parse).
- testing/fake-claude.cjs: stand-in for `claude` used by every test. testing/fixtures/claude: recorded real output.
  testing/fake-codex.cjs and testing/fixtures/codex: the same for the Codex CLI (GPT tasks: the runner's
  src/agents/codex.ts translates Codex's app-server to Claude's stream-json, so the coordinator sees one protocol).
- scripts/: probe-claude.ts (probes the real CLI), runner-smoke.ts (real runner + real Claude, `npm run test:live`),
  coordinator-smoke.ts (real runner + coordinator + real Claude, `npm run test:live:coordinator`), router-smoke.ts
  (the router with the real Claude, `npm run test:live:router`), e2e-server.ts (the Playwright test server),
  make-icons.ts (draws the app icons and favicon from the hub-and-nodes design: `node scripts/make-icons.ts`),
  companion-shots.ts (screenshots of the cat in a dev-only preview), setup.mjs (the entry of `npm run setup` and
  `npm start`: checks Node, runs npm ci in a clone when needed, links the workspace packages; plain JS so old Node gets a
  clear message) and setup.ts (the quick start: checks, a local-only config, the web build, start; tailnet, hub,
  add-machine, join, projects (the project wizard, terminal only: packages/deploy/src/projectWizard.ts, tested in
  projectWizard.test.ts), doctor, service install|remove; `--dir`/ports for a separate test install; tested by
  packages/deploy/test/setup.test.ts), package.ts (`npm run package`: the release package in release/) and
  package-test.ts (`npm run package:test`: installs and starts it in a temp folder), deploy.ts (`npm run deploy`: releases on a Mac hub, over
  SSH or `--local`), live-check.ts (`npm run test:live:deploy`), mac/install-agents.ts and mac/install-release.sh (run
  on a release-based Mac hub), pc/install-startup.ts (a Windows runner's start-up).
- docs/architecture.md: how the parts fit together. docs/notes/deploy.md: what runs where, deploying, checking,
  removing. docs/notes/live-checks.md: the manual checks. docs/notes/api.md: the client API.
- docs/notes/claude-cli.md: what the real CLI does, as probed. docs/notes/codex-sessions.md: Codex's session files, as
  the Import screen reads them.

## Commands
- `npm test` (vitest), `npm run typecheck`, `npm run lint`. One file: `npm test -- packages/runner/test/x.test.ts`.
- The scripts run `node node_modules/vitest/vitest.mjs` directly, because some endpoint-protection tools block
  `node_modules\.bin\vitest.cmd` ("Access is denied"). Do not use `npx vitest`.
- oxlint prints nothing when there is nothing to report.
- `npm run build:web` builds the web app; `npm run dev -w @switchboard/web` runs Vite with `/api` and `/ws` proxied
  to a coordinator on 127.0.0.1:7700.
- `npm run test:e2e`: builds the web app, then runs the Playwright tests (fake Claude only, about 2–3 min). Playwright
  uses `channel: 'chromium'`, because some endpoint-protection tools block its headless shell (spawn EPERM).
- The web package has its own tsconfig; `npm run typecheck` checks both.
- `npm run test:live`: starts the real runner with the real Claude Code (haiku, one turn). Costs a little usage.
- `npm run test:live:coordinator`: the real runner and coordinator with the real Claude Code (two haiku turns, one
  Fable turn). Costs a few cents of usage.
- `npm run test:live:router`: the router and its tasks with the real Claude Code (haiku). Costs a few cents of usage.
- `npm run test:live:codex`: GPT tasks: the runner with the real Codex CLI (two short turns of the ChatGPT plan).
  `npm run probe:codex`: the real `codex app-server` itself (docs/notes/codex-cli.md, testing/fixtures/codex).
- `npm run release:check`: gitleaks plus the private denylist (~/.switchboard/private/denylist.txt, optional) over
  the commits no remote has yet (`-- --range <rev>`, `-- --tree` for every tracked file). .githooks/pre-push runs it
  with the tests once `git config core.hooksPath .githooks` is set. Hits never print the matched text.
- CI: .github/workflows/ci.yml (typecheck, lint and unit tests on Linux, macOS and Windows; e2e on Linux; gitleaks).
  .github/workflows/release.yml: on a `v*` tag, ci.yml, then the package built once, installed and started on all three,
  then a GitHub Release (only that job may write). Run by hand it is a dry run. docs/notes/workflow.md "Releases".
- `npm run package` / `npm run package:test`: build the release package from HEAD (leak-checked) and try it in a temp
  folder with its own ports and data. Versions: the root and every packages/*/package.json, all the same.
- `npm run setup`: the quick start (safe to re-run: never replaces a config or the database); `npm start` runs it in
  the terminal. Try it with `-- --dir <temp> --port … --runner-port … --lock-port …`, never against ~/.switchboard.
- `npm run setup -- doctor`: checks Node, Claude Code, Tailscale and the configs on this machine.
- `npm run deploy`: deploys the committed code as a release to a Mac hub over SSH, or on the hub with `-- --local`
  (`-- --restart-runner` also restarts its runner). Runners on other machines run from a clone: pull, then restart.
- `npm run test:live:deploy`: checks the deployed Switchboard through the app address (`-- --task` adds a haiku turn on
  each machine, a few cents).
- Over SSH to a Mac, do not judge Claude's sign-in by `claude auth status` (SSH cannot use the login Keychain the way
  launchd does).

## Rules
- Node >= 24 runs the TypeScript directly: no build step (scripts/setup.mjs is the one plain-JS file). Import with `.ts` extensions. Only erasable syntax: no enum,
  no namespace, no constructor parameter properties. Use `import type` for types.
- The runner never accepts raw `claude` arguments or paths from the network: only project names from its own config.
  The one exception is `POST /shares` (src/shares.ts), which takes a path inside a project once, checks it (real path inside
  the project, share or temp folder, no secrets, size cap) and serves only the id it issues.
- Tests never start the real Claude. Never log tokens, Claude stdout content, or `claude auth status` output.
- Never put personal data in tracked files: no real hostnames, tailnet names, Tailscale IPs, user names, home folders,
  emails or private project names. Tests use 100.64.0.x, `*.tail1234.ts.net`, `user@example.com` and neutral folders.
  Configs, logs, uploads and real Claude output never get committed.
- Commit on a branch and merge to main locally. Never push, add a remote or publish unless the owner asks; a push
  goes through the release check (never `--no-verify`, never `--force`). Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The scripts and tests need only Node (no Python).

## Sharing files with the user
`share_file` (task tool, and the router's own tool) gives the user an Open/Download link in the chat. A file must be inside
the share folder (`~/.switchboard/share`, `C:\Users\<user>\.switchboard\share` on Windows: `<dataDir>/share`, created when
the runner starts, always allowed, any project, the router too, no approval), the project folder, the temp folder, or
Downloads (asks first). Put files to hand over in the share folder. A file in a protected place (secrets, `.git`, the rest
of `.switchboard`) is refused: copy it into the share folder and share the copy. `.switchboard/uploads` (their own
attachments) can be shared directly.
