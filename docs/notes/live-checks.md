# Live checks

The checks no automated test can make (spec section 11, item 7, and section 14, items 6 and 8). They need real
devices. The table is written for a Mac hub (`mac`), a Windows machine (`pc`), an iPhone, an iPhone Duo and an iPad;
adapt it to your own machines. Work through them after a fresh install and after any change to the layout, the service
worker or the deploy. Record the date and what happened in the Result column.

The app address is `https://<hub>.<tailnet>.ts.net` (`app` in `~/.switchboard/deploy.json`).

| # | Check | How | Result |
|---|---|---|---|
| 1 | The `tailscale serve` certificate works | Open the app address in Safari on the iPhone and in Edge on the PC: a padlock, no warning, the threads screen loads, both machine dots are green. | 2026-12-08, PC only: Chromium on the PC loaded the app over HTTPS with no certificate error, both dots green (live check through the app address passed). The first request after `tailscale serve` timed out while the certificate was issued; the retry worked. iPhone not yet checked. |
| 2 | Home-screen install on the iPhone, with no blur or seam at the top | Delete any old Switchboard icon first (iOS keeps the head and manifest settings from when the icon was added). Safari → Share → Add to Home Screen. The icon is the near-black icon with the accent-coloured hub-and-nodes glyph; it opens full screen with no Safari bars. The status bar is the same flat colour as the headers below it, with no blur, no band and no seam, in light and dark mode, on the Threads screen and in a thread workspace, and while offline. Nothing is cut off under the status bar, and there is no empty band above the headers. | |
| 3 | Push arrives while the phone is locked (spec section 14, item 6) | In the home-screen app: Settings → turn on "Notifications on this device" (allow the prompt) and "Tell me when a task finishes a turn". Send `@pc count to 50 slowly, one number per line` and lock the phone at once. A notification arrives when the turn ends; tapping it opens that task. | |
| 4 | The iPhone Duo, fold flags off | Open a task that is streaming on the open Duo in landscape. Fold to the closed screen and unfold again while it streams: the task stays on screen, the draft and its cursor stay, the scroll position stays on the same message, the stream keeps going. | |
| 5 | The iPhone Duo, fold flags on | Settings → Apps → Safari → Advanced → Feature Flags: turn on Device Posture API and Viewport Segments API. Repeat check 4, then hold the Duo half folded in book pose (the divider sits exactly on the fold) and in laptop pose (the conversation on the top half, the composer on the bottom). | |
| 6 | The closed Duo's side column | On the closed Duo, Safari keeps a side column for its controls. It must look seamless: the same colour as the app, in light and dark mode. Check in Safari and in the home-screen app. | |
| 7 | iPad Split View | Open the app beside another app at a third, a half and two thirds of the screen: each width gets a sensible layout (Compact, Medium or Wide) with nothing cut off. | |
| 8 | PC sleep and wake | Put the PC to sleep: within a minute the app shows the PC offline. Wake it: it comes back online by itself. | |
| 9 | Both LaunchAgents come back after a Mac reboot | Restart the Mac and sign in (FileVault waits for that). Within a minute of signing in the app shows the Mac online; `npm run test:live:deploy` passes. | |
| 10 | The PC runner starts at logon | Sign out of Windows and back in (or reboot). Within a minute of logon the app shows the PC online; `%USERPROFILE%\.switchboard\logs\runner.log` shows one runner starting and, 20 s later, the second launcher exiting ("another Switchboard runner already holds…"). | |
| 11 | VS Code shows sessions started in Switchboard | Start a task in a PC project from the app. In VS Code's Claude Code session history for that folder, the session is there and opens. | |
| 12 | Forking a session that is open in VS Code | With a session open in VS Code, open Recent sessions in the app and Continue as a copy (a fork): a new task starts from that conversation and VS Code's session is unchanged. | |
| 13 | The Mac stays awake while a task runs | Start a task on the Mac. `pgrep -fl caffeinate` on the Mac shows `caffeinate -i -w <runner pid>` while it runs, and nothing once the task's process has ended. | 2026-12-08: a Mac task held `caffeinate -i -w <runner pid>` while it ran (seen in the plan 5 draft) and `pgrep` showed none 10 s after the live check stopped its tasks. |
| 14 | Claude signed in under launchd (spec section 14, item 8) | `npm run test:live:deploy -- --task` passes: a haiku turn on the Mac through the LaunchAgent. | 2026-12-08: passed through the app address, Mac turn ok ($0.0023, 2.1 s) with the Keychain token. |
| 15 | The home-screen app opens offline | Open the home-screen app once online and look at a thread. Turn on Airplane mode, force-quit the app and open it again: it opens at once on the last known threads, that thread's messages are there, and it shows "Reconnecting…". Turn Airplane mode off: it reconnects by itself. | |
| 16 | A deploy reaches the home-screen app | After an `npm run deploy` that changes the web app, switch to another app and back twice: the second return reloads into the new version, and a half-typed draft is still there. | |
| 17 | Workbench tabs on the iPhone (plan 6) | Open a thread with tasks. Tap between Router and task tabs, then use the iOS swipe-back: it goes straight to Threads, not back through the tabs. Close a task tab (⋯ → Close tab): the task keeps running and stays in the tree. A tab strip with many tasks scrolls sideways and keeps the active tab in view. | |
| 18 | Approvals with the thumb (plan 6) | On the iPhone, a permission card's No / Yes / Always fit on one row and are easy to hit. "Always" appears only when Claude offers a rule, and its footnote names it. Type a note, then No: Claude gets the note. Answer one with the phone offline (Airplane mode): the card says "Will send when back online", and it is sent when you reconnect. | |
| 19 | The open Duo's fold (plan 6) | Open Duo in landscape: the Router on the left screen, the task tabs on the right, the status bar split per half. Nothing sits on the crease, with or without the fold flags. Fold to the closed screen: the task that was on the right is the active tab. Unfold: it is back on the right. | |
| 20 | The cat (plan 6) | On the PC (Desktop width) the cat is in the sidebar's COMPANION view. It sleeps when nothing runs, thinks while a task or the router works, perks up for an approval and is happy when a turn finishes. Give a treat plays the meal. On the open Duo it sits in a thread's empty task area. On the iPhone, in portrait or landscape, there is no cat, and the app stays as fast as before. | |
| 21 | The icon and favicon (plan 6) | After re-adding the home-screen icon: the near-black icon with the accent-coloured hub-and-nodes glyph on the iPhone, iPad and Duo home screens. The Edge tab, history and bookmarks show the same icon (Ctrl+F5 once if the old one is cached). Installed web apps keep the icon they were added with: remove and re-add Safari's Add to Dock app, a Chrome or Edge installed app (chrome://apps, right-click, Remove from Chrome, then install again) and the iPhone/iPad home-screen icons to pick up a new design. The Mac app switcher and Dock should show the sharp 1024 px icon, not a 180 px one. | |
| 22 | Threads: archive, delete, pin, groups (plan 7) | On the iPhone, long-press a thread: Pin, Move to group ▸ New group…, Rename. On the PC, right-click a thread: Archive (it moves to "Archived (N)"), then Unarchive. Delete a thread with a running task: it offers "Stop all and delete". The sort and group menus in the THREADS header reorder the tree. | |
| 23 | Model and effort (plan 7) | In a task tab, the "Default ⌄" pill: choose Haiku while it runs. A notice says the model was set, and the next turn uses it. Choose an effort: the note says it applies at the next start. In the Router tab, the pill sets the defaults for new tasks in that thread. | |
| 24 | Projects from the dev folders (plan 7) | Tap `@pc` in the router composer: the picker lists the projects under its project roots with their folders, and search finds them. Pick a project and send a short message: the task runs in that folder. Make a new folder in a project root: within 30 s it shows in the picker. | |
| 25 | Status bar and Home (plan 7) | On the PC: ping in ms, each machine with busy/slots and CPU and memory meters, task counts, today's spend, 5h with a countdown, weekly and Fable. Each opens a popover or its page. At `/`, the Home dashboard shows live machine cards, Running now, Needs you, Usage and Recent threads. On the iPhone, the overview strip sits under the top bar. | |
| 26 | Getting around (plan 7) | "‹ Threads" on the phone, Home in the rail and the brand mark on the PC, and Esc on the PC all go home. Ctrl+K opens the palette: type `>` for commands, or a project name for "New task on pc in …". | |
| 27 | Archive all and delete all (plan 8) | THREADS ⋯ (phone: top bar ⋯): Archive all finished threads, then Unarchive all. Delete all archived asks first with the count. Delete all threads needs the count typed. A toast reports what was skipped and why. | |
| 28 | Slash commands (plan 8) | In a task tab type `/`: your skills (superpowers, stop-slop …) and Claude's built-ins show with descriptions; pick `/context` and its table renders; `/compact` shows Compacting… then Compacted. `/model haiku` switches the task. In the Router tab `/` offers Switchboard's commands. | |
| 29 | Phone navigation motion | On the home-screen app: open a thread from Threads and it slides in from the right; "‹ Threads" slides it back off. Swipe from the left edge: the thread follows the finger over the dimmed tree; let go past a third (or flick) and it goes back, a short slow drag springs back. The status bar never moves. With Reduce Motion on, the taps are instant. | |
| 30 | Attachments (plan 9) | On the iPhone, in the home-screen app. In a thread's Router tab, tap the paperclip: the system menu offers Photo Library, Take Photo and Choose File. Pick a photo from the library: its chip shows a thumbnail, the name and the size, and a ring while it uploads; Send turns on when it is done. Send "what is in this photo?": the Router describes the photo, and the sent message shows the chip, which opens the photo in the viewer (check 32). Then, in a task tab, attach a log file from Files and ask "how many lines say ERROR?": the task answers from the file saved in its project (`.switchboard/uploads/`), and in a git project the file does not show in `git status`. | |
| 31 | Links open outside the app | On the iPhone and the iPad, in the home-screen app, iOS 17 or later. Ask the Router for a markdown link and a bare URL ("reply with [Example](https://example.com) and https://example.org"). Type a draft, then tap each link: Safari comes to the front with that page (iOS may ask first). Switch back: Switchboard is as you left it, draft and scroll position kept, no reload. If Safari does not open, the page opens in a sheet over the app instead after about a second; then turn off Settings → Appearance → "Open links in Safari" and record the iOS version here. On the PC, a link opens a new tab and the app tab stays put. | |
| 32 | Attachments open in the viewer | On the iPhone and the iPad, in the home-screen app. In a task, send two photos and a PDF, type a draft and scroll the transcript up a little. Tap a photo chip: the viewer covers the app with a large Close, the photo, "1 of 3", and Open in Safari and Share (no Download). Swipe sideways to the next photo and the PDF card. Close it each way in turn: Close, a swipe down, a swipe in from the left edge. Each time Switchboard is exactly as it was: the same tab, the draft, the scroll position. Share on the photo offers Save Image and Save to Files with the photo itself (not a link). Open in Safari brings Safari up with the file, already signed in (Tailscale); switch back and the viewer is still open. Tap the PDF chip and Open in Safari: Safari shows the PDF. Command palette → Export this thread: the viewer shows the .md file and Share saves it to Files. On the PC, Escape and the browser's Back close the viewer, and Download saves the file. | |
| 33 | Back to work from a page | On the PC, open a thread with a task tab in the task group and click into the Router composer. Rail → Usage, then Threads: the same thread, the same two tabs, the cursor back in the Router composer (and the sidebar Usage on the Router's machine). The same from Import chats and Settings, and from the task composer. Home in the rail still goes Home. On the iPhone, in a task tap the status bar's usage, then ‹ Back: the task again; Usage opened from Threads goes Back to Threads. | |
| 34 | Usage follows the task | On the PC, a thread whose router runs on the PC with a Mac task open in the task group. Click in the Router composer: the sidebar Usage still shows the Mac. A thread with no task yet: the router's machine. | |
| 35 | Claude or GPT for a task | On the iPhone and the PC, on a machine with Codex signed in (`codex login`): in a thread's Router tab open the model pill, pick AI → GPT (Codex): the pill says GPT. Send `@pc/<project>` and a short request. The task tab shows "GPT" where the model pill would be, and the reply comes from GPT. With a machine without Codex, or signed out, as the target, the reason shows under the box and Send does nothing. A new page load is Claude again. | |

## Found while writing plan 5 (2026-12-08)

- Under launchd on the Mac, the Keychain is readable and Claude Code runs signed in, both with its own sign-in and with
  the `claude-runner-token` token (a haiku turn passed). Over SSH, `claude auth status` fails: SSH sessions cannot use
  the login Keychain the same way, so check Claude through the LaunchAgent (check 14), not over SSH.
- The Mac runner holds `caffeinate -i -w <runner pid>` while a Claude process runs and lets go when the last one ends.
- A second runner started by hand exits at once ("another Switchboard runner already holds 127.0.0.1:7719") and the
  first keeps its tasks.
- The runner picks the newest Claude Code it finds: on both machines that was VS Code's extension copy (2.1.337), not
  the older standalone install.
- HTTPS certificates must be turned on for the tailnet (admin console → DNS → HTTPS Certificates) before
  `tailscale serve` can serve the app. Service workers, push and home-screen install need HTTPS.

## iOS keyboard and the composer (iPhone and iPad, home-screen app)

Playwright cannot raise a real keyboard (keyboard.spec.ts uses a stand-in visual viewport), so check on the devices:

1. Router composer: tap `@mac`, choose a project (or "Let the router choose"). The text is in the box, the keyboard opens once (no
   close-and-reopen), and the whole composer (box, chips, attach, send) sits just above the keyboard with no scrolling.
   The latest message is still visible above it.
2. Tap `!` while typing: the keyboard stays up and the box keeps the focus.
3. A task tab's composer and the approval card's answer box: tapping in them lifts them above the keyboard the same way.
4. Dismiss the keyboard (tap outside, or Done), then switch to another app and back, and rotate the device: the composer is
   back at the bottom with no gap.
5. iPad (also with a hardware keyboard attached, and in Split View): same as 1 and 4; with a hardware keyboard the
   composer must not jump up.

## GPT (Codex)

- `npm run probe:codex` (`scripts/probe-codex.ts`): the real `codex app-server` itself, in temp folders with made-up
  content; `-- --record` rewrites `testing/fixtures/codex`. Re-run after every Codex upgrade (docs/notes/codex-cli.md).
- `npm run test:live:codex` (`scripts/codex-smoke.ts`): the runner's process manager with the real Codex: one turn,
  then the same thread resumed in a new process. Two short turns of the ChatGPT plan.
- On a Windows runner: check that the npm install's native `codex.exe` is found (Settings → Machines shows the Codex
  version), and that an Auto task's command outside the project raises a card (Codex's Windows sandbox).
