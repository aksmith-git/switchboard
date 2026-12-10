# Contributing

Thanks for your interest in Switchboard. Bug reports, ideas and pull requests are welcome. For anything large, please
open an issue first so we can agree on the approach.

## Setup

You need Node.js 24 or newer and git. Claude Code and Tailscale are not needed for the tests.

```sh
git clone https://github.com/<owner>/switchboard.git && cd switchboard
npm ci
```

## Checks

```sh
npm run typecheck     # both tsconfigs (Node packages and the web app)
npm run lint          # oxlint; prints nothing when all is well
npm test              # vitest unit tests (one file: npm test -- packages/runner/test/x.test.ts)
npm run test:e2e      # builds the web app, then the Playwright browser tests (a few minutes)
```

The first time, install a browser for the e2e tests: `node node_modules/@playwright/test/cli.js install chromium`.
The scripts call `node node_modules/…` directly instead of `npx`, because some endpoint-protection tools block the
`.cmd` shims on Windows.

The live tests (`npm run test:live`, `test:live:coordinator`, `test:live:router`) start the **real** Claude Code with
your own account and cost a little usage. They are opt-in and never part of CI.

## How the code is written

- Node runs the TypeScript directly (type stripping): there is no build step except for the web app. Import with
  `.ts` extensions, use `import type` for types, and use only erasable syntax (no `enum`, no `namespace`, no constructor
  parameter properties).
- Logic goes in small pure modules with tests next to them in each package's `test/` folder. Components and scripts
  stay thin.
- Messages between the parts are zod schemas in `packages/protocol` (strict objects). A change that breaks
  compatibility between the hub and runners bumps `PROTOCOL_VERSION`.
- The runner never accepts raw `claude` arguments or paths from the network, only project names from its own config.
- Tests never start the real Claude: use `testing/fake-claude.cjs`.
- `CLAUDE.md` describes the layout in more detail (it doubles as the guide for Claude Code working on this repo).

## Never commit personal data or secrets

- No configs (`~/.switchboard/*.json`), tokens, keys, logs, databases, uploads or real Claude output.
- No real hostnames, tailnet names, Tailscale IPs, user names, emails, home folders or private project names, in code,
  tests, docs, screenshots or commit messages. Tests use `100.64.0.x`, `*.tail1234.ts.net`, `user@example.com` and
  neutral folders such as `/home/sam/code/my-app`.
- Recorded Claude output (`testing/fixtures/claude/`) must be sanitised before it is committed.
- Personal notes for your own setup go in `CLAUDE.local.md` or `.private/`, which are gitignored.

## Before you push

The repository has a release check that runs [gitleaks](https://github.com/gitleaks/gitleaks) over the commits you are
about to push, plus an optional private denylist, then typecheck, lint and the tests. Turn it on once per clone:

```sh
git config core.hooksPath .githooks
```

It needs gitleaks installed (`brew install gitleaks`, or a release binary). To also catch identifiers that are
personal to you rather than secret (your machine names, tailnet, user name, employer), list them in
`~/.switchboard/private/denylist.txt`, one case-insensitive regular expression per line (`#` starts a comment). The
file stays outside the repo; without it the check skips that step. You can also run the check by hand:

```sh
npm run release:check                       # the commits on this branch that no remote has yet
npm run release:check -- --range main       # every commit reachable from main
npm run release:check -- --tree             # every tracked file as it is now, binaries included
```

Hits name the file or commit and the denylist line, never the matched text.

## Workflow for maintainers

Changes are made on short-lived branches, checked, merged into `main` and pushed through the pre-push release check;
CI must be green before a deploy. Claude tasks commit or push only when asked. Changes made on another machine are
handed over as a branch or as `git format-patch` files. The steps, deploying and tagging are in
[docs/notes/workflow.md](docs/notes/workflow.md).

## Pull requests

- Keep each pull request to one change, with tests.
- Make sure the checks above pass; CI runs them on Linux, macOS and Windows.
- Update the README, `docs/` or `config/README.md` when behaviour or setup changes.
- By contributing you agree that your contribution is licensed under the MIT licence.
