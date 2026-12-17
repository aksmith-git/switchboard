# Carry on with work you already started

You already have a project folder and some Claude Code sessions in it, from the terminal or from VS Code. This page
shows how to pick that work up in Switchboard, and what happens to the sessions you started elsewhere.

It assumes Switchboard is installed and running ([Quick start](../README.md#quick-start)). The examples use a machine
called `studio` and a project folder `~/code/garden-planner`. Use your own names.

## 1. Make the project visible

Switchboard only starts Claude in folders that a machine's runner knows about. Each machine has its own list, in
`~/.switchboard/runner.json` (`%USERPROFILE%\.switchboard\runner.json` on Windows). The list can hold two kinds of
entry:

- **Project roots** (`projectRoots`): every folder directly inside a root is a project, named after the folder.
- **Named projects** (`projects`): one folder each, under a name you choose.

**If the folder is already inside a project root**, there is nothing to do. The first setup makes
`~/switchboard-projects` a root unless you name others with `--project-root`. Move, clone or create the folder inside a
root and it shows up within a minute, with no restart. The runner looks at its roots again every 30 seconds. It skips
folders whose names start with `.` or `_`.

**On a first setup**, you can name your folders straight away:

```sh
npm run setup -- --project-root ~/code                           # every folder in ~/code becomes a project
npm run setup -- --project garden-planner=~/code/garden-planner  # just this one folder
```

`join` (on an extra machine) takes the same two options. These options only apply the first time: once the configs
exist, running setup again keeps them as they are and says so.

**Later, for a folder outside every root**, run this in a terminal on that machine:

```sh
npm run setup -- projects
```

It lists the folders where you have used Claude Code, with how many sessions each has, and some usual places for
code. You pick which to add, as single projects or as roots, or type a folder yourself. It shows exactly what will
change before it writes `runner.json`, and `Ctrl-C` changes nothing. Folders can only be added this way on the machine
itself: the app cannot add them.

Or edit that machine's `runner.json` by hand: add the folder to `projects`, or add a new root to `projectRoots`:

```json
"projects": { "garden-planner": "/Users/sam/code/garden-planner" },
"projectRoots": [{ "path": "/Users/sam/code", "tag": "code" }]
```

Either way, then restart that machine's runner (the wizard reminds you, but does not do it): `Ctrl-C` and `npm start` if it runs in a terminal, or
`npm run setup -- service install` if it runs as a service. Restarting a runner interrupts any task running on that
machine (Resume carries it on afterwards), so do it when nothing important is running.

Keep roots narrow. Every folder in a root can be worked on from your phone, so point a root at a folder of projects,
not at your home folder. For a single folder, a named project is the tighter choice.

## 2. Find your earlier sessions

Switchboard has two ways in. Both read the sessions that Claude Code keeps on that machine, including ones started
in VS Code.

**Recent sessions**: the clock icon in the left rail on a desktop, or at the foot of the thread list on a phone. Open
a machine, then a project. Its sessions are listed newest first (the newest 50). Tap one to see its last messages,
then choose:

- **Continue as a copy** starts a *copy* (a fork) of the session and carries on in the copy.
- **Resume here** carries on *in the same session*. It is greyed out, with a warning, when the session's file changed in the
  last 2 minutes, because it is probably still open somewhere else.

**Import chats**: the download icon in the left rail, or at the foot of the thread list on a phone. Pick the machine
and project. The list can be searched, and filtered by where each chat came from (**VS Code**, **CLI**, **Codex**,
**Other**). Tick up to 20 chats, choose **Into** (a new thread or one you already have), then **Import**. Each chat
becomes its own task, and its earlier messages are shown in the task so you can scroll back through them. Codex chats
are covered here too: Claude is given the Codex conversation when you send your first message.

Either way, nothing runs until you send a message. The new task waits with "send a message to continue this
session", so opening one costs nothing. A session continued from Recent sessions does not show the earlier messages
in the task, only in the preview, but Claude still has the whole conversation.

## 3. What happens to the original session

| | Continue as a copy (Recent sessions), Import chats | Resume here (Recent sessions) |
|---|---|---|
| Session | A new session, copied from the original | The same session |
| The original | Never changed | Gets the new messages |
| Safe while it is still open in VS Code or a terminal | Yes | No: close it there first |

**Use Continue as a copy (or Import) when in doubt**, and always when the session is still open in VS Code or a terminal. The
original stays exactly as it was, and the two copies go their own ways from that point.

**Use Resume here** when you have closed the session everywhere else and want one unbroken history. Only one program should
write to a session at a time. The 2-minute warning is a guess based on when the file last changed, so a session left
open but idle for longer than that is *not* flagged. Close it yourself first.

## 4. Back at your desk

Work started in Switchboard is an ordinary Claude Code session in the project folder, so you can carry on with it at
the computer.

- **After Resume here**, it is the session you started with. Open it again from Claude Code's list of earlier sessions, or
  run `claude --resume` in the project folder and pick it.
- **After Continue as a copy or Import**, it is a new session. In the task's **⋯** menu, **Copy session id** (it appears once
  the task has run), then in the project folder run `claude --resume <session id>`.

Switchboard keeps a task's Claude running for 30 minutes after its last reply (`limits.idleStopMinutes` in the hub's
`coordinator.json`), then lets it go. Before picking a session up at the desk, let the task finish and wait for that.
If you want to start at once, run `claude --resume <session id> --fork-session` instead, so the desk gets a copy of
its own.

## 5. When a project or session does not show up

- **The project is not listed.** The folder is not in that machine's list. Check that it sits directly inside a
  project root (not deeper, and its name does not start with `.` or `_`), give a new folder up to a minute, or add it
  as in step 1 (`npm run setup -- projects`) and restart the runner. `npm run setup -- doctor` on that machine checks its configs.
- **The project is there but has no sessions.** Sessions belong to the exact folder Claude Code was started in. A
  session started in a parent folder or a subfolder belongs to that folder, not to the project. Add that folder
  instead, or start new work from the project folder.
- **The session is on another machine.** Each machine lists only its own sessions. Open the machine where you ran it.
- **The machine is offline.** Its sessions cannot be read until it is back. Settings → Machines says what to check.
- **An older session is missing from Recent sessions.** It shows the newest 50. Import chats lists more and can be
  searched.
