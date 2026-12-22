# Development workflow

How changes to Switchboard are made, checked and published. It is written for one maintainer who runs Switchboard on
several machines, and applies to anyone who works the same way.

## One source of truth

Pick one machine and one remote as the source of truth. Changes are made in that clone, merged there, and pushed to
the remote's default branch (`main`). Other machines either run a runner only, or work from their own clone and send
changes back as described below. Never edit the code on a machine that is only running a release.

## Making a change

1. Start a short-lived branch from the current default branch: `git switch -c <topic>`.
2. Make the change with its tests. Run `npm run typecheck`, `npm run lint` and `npm test`; run `npm run test:e2e` when
   the web app changed.
3. Commit with a message that says what changed and why.
4. Merge into the default branch (fast-forward when you can) and delete the branch.
5. Push. The pre-push hook (`git config core.hooksPath .githooks`, once per clone) runs `npm run release:check` first:
   secret scan, optional private denylist, typecheck, lint and tests. Never skip the hook and never force-push.
6. Wait for CI on the pushed commit to go green before you deploy or call it done.

## Claude tasks and git

A Claude task commits or pushes only when the owner asks, or has said to keep the repository up to date. In that case
the router can start a task on the source-of-truth machine to do it, and the task follows the steps above. A task that
runs on another machine does not push; it hands its changes over (next section).

## Handing changes over from another machine

Preferred: push a topic branch from that machine's clone to the remote and open a pull request, or have the
source-of-truth machine fetch it. When that machine has no access to the remote, or the task has no clone:

- Export the commits as patches: `git format-patch <base>..HEAD -o <folder>`, where `<base>` is the last commit that
  the source of truth already has.
- Note the base commit, the tip commit and a SHA-256 of each patch file in a short manifest next to them.
- Move the folder to the source-of-truth machine over a private channel (for example a short-lived file server on the
  private network), then apply with `git am` on a branch at the base commit and check as above. Rewrite authorship to
  the repository's configured identity if needed.

Keep personal data out of patches too: author lines, hostnames and paths are fixed when the patch is applied.

## Deploying

From the source-of-truth machine, after the checks and CI are green:

1. Back up the database (see [deploy.md](deploy.md)).
2. `npm run deploy -- --local` (on a Mac hub; other setups update from a clone, as deploy.md describes).
3. Run `npm run test:live:deploy` (or `node scripts/live-check.ts --local`) and confirm every machine is online.

A deploy restarts the coordinator, not a runner, unless `PROTOCOL_VERSION` changed or you pass `--restart-runner`.
Restarting a runner interrupts the tasks running on it, so do that when nothing important is running.

## Keeping private values out

Real configs, tokens, hostnames, tailnet names, personal paths, project lists and private notes never go in the
repository, in code, tests, docs or commit messages (see [CONTRIBUTING.md](../../CONTRIBUTING.md)). Personal notes live
in `.private/` or `~/.switchboard/private/`, which are outside the tracked tree. Features that need personal data
(such as `router.projectIndexFile` in [config/README.md](../../config/README.md)) take a path to a private file
instead of the data.

## Releases and tags

A release is a GitHub Release with a prebuilt package, made by `.github/workflows/release.yml` from a version tag.

1. Set the version in the root `package.json` and every `packages/*/package.json` (all the same, `x.y.z`), commit,
   merge to the default branch, push, and wait for CI.
2. Try the package locally: `npm run package` (builds `release/switchboard-<version>.tar.gz` and `.zip`,
   `SHA256SUMS.txt` and `release-notes.md` from the committed code, with the leak check), then
   `npm run package:test` (unpacks each archive into a temporary folder, sets it up with its own ports and data, starts
   it, checks it and stops it; never touches `~/.switchboard`). Read `release/release-notes.md`.
3. Optional dry run in CI: Actions → Release → Run workflow. It runs the checks, builds the package and tests it on
   Linux, macOS and Windows, and keeps it as a workflow artifact; nothing is published.
4. Tag and push the tag: `git tag -a vX.Y.Z -m "Switchboard X.Y.Z"`, `git push origin vX.Y.Z`. The workflow checks
   that the tag matches `package.json`, runs the full checks (`ci.yml`), builds the package once, tests it on the
   three systems, and only then publishes the release. A tag with a pre-release part (`v1.0.0-rc.1`) makes a
   pre-release.

Push tags only when you mean to publish a version. The notes list the commit subjects since the previous tag, so write
them for readers.

The app shows them too: **Settings → Updates → Recent changes** lists the last 30 commit subjects on the branch the web
app was built from (`git log --first-parent`, so a merged branch is one line). A merge written as
`Merge <branch>: <what it brought>` shows as what it brought; a GitHub pull request merge shows the pull request's
title; other merges are left out (`packages/web/src/changes.ts`).
