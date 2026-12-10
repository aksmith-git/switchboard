## What and why

<!-- What this changes, and the problem it solves. Link an issue if there is one. -->

## Checks

- [ ] `npm run typecheck`, `npm run lint` and `npm test` pass
- [ ] `npm run test:e2e` passes (for changes to the web app)
- [ ] New logic has tests; tests use the fake Claude (`testing/fake-claude.cjs`), never the real one
- [ ] No personal data: no real hostnames, tailnet names, Tailscale IPs, user names, emails, home folders or private
      project names; tests use `100.64.0.x`, `*.tail1234.ts.net`, `user@example.com` and neutral folders
- [ ] No configs, tokens, logs, uploads or real Claude output
- [ ] Docs updated (README, `docs/`, `config/README.md`) if behaviour or setup changed

## Security

<!-- Does this change who can reach a runner or the coordinator, what Claude may run, or what is logged? If so, say how. -->
