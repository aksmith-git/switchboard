# Security

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through GitHub instead: on this
repository's **Security** tab, choose **Report a vulnerability**. Include what you found, how to reproduce it, and
what an attacker could do with it. You will get an answer as soon as possible; this is a personal project, so please
allow a little time.

Fixes are made on the latest version only.

## Threat model

Switchboard lets whoever can use its web app run Claude Code, and therefore arbitrary commands, on every machine
linked to it. That is its purpose. Its security depends on making sure only its owner can use it, and on limiting
what a single compromised part can do.

**Trusted:** the owner's Tailscale identity; the machines the owner installs Switchboard on; the Claude Code CLI on
each machine; Tailscale itself.

**Boundaries Switchboard enforces**

| Boundary | Enforcement |
|---|---|
| Internet → coordinator | The coordinator binds to `127.0.0.1` and is published only with `tailscale serve` (never Funnel). |
| Tailnet → coordinator | Every API request and WebSocket needs a Tailscale login listed in `allowedLogins`, taken from the header `tailscale serve` sets. The MCP endpoints use per-process bearer tokens (only their hashes are stored). |
| This computer → a local-only coordinator | With `"access": "local"` (the one-computer try-out) there is no login: only a loopback peer, a Host of `127.0.0.1`/`localhost`/`[::1]`, no proxy headers (so nothing through `tailscale serve`, Funnel or a tunnel) and no Origin but its own (no other site's page, no DNS rebinding). The config refuses any runner or listen address off loopback. Any local program can reach it, as with the hub's `127.0.0.1`. |
| Network → runner | A per-machine 256-bit token, compared in constant time, **and** a `tailscale whois` check that the caller is the hub. |
| Coordinator → runner | Structured requests only. The runner builds the `claude` command line itself, from project *names* in its own allowlist; it never accepts arguments or paths from the network. Upload file names are reduced to safe base names. |
| Claude → the machine | Claude Code's own permission modes. Auto by default, with anything it does not approve itself sent to the owner; Bypass is per task, confirmed, and audited. The router has no built-in tools at all. |
| Secrets at rest | Configs live in `~/.switchboard/`, created with owner-only permissions. Tokens and Claude output content are never logged. |

**Known limits**

- The login header is trusted as it arrives. A process on the hub can call `127.0.0.1:7700` and set it itself, and a
  process on any device signed in to the owner's tailnet identity gets it from `tailscale serve`. Either can use the
  whole API as the owner: start threads and tasks, change modes, and answer approval cards (including its own). Claude
  tasks run with the owner's account on those machines, so a task can do this too. Switchboard tells tasks to use its
  `start_task` tool (which asks the owner first) and labels threads and tasks made without the web app's client header
  as started by a script, but that label is not a security boundary: any caller can send the header.

**Out of scope**

- Anyone who can already use the owner's tailnet identity, or who controls the hub or a linked machine.
- Exposing Switchboard in ways the docs warn against (Funnel, public ports, a shared tailnet, very broad project roots).
- What Claude Code does once the owner approves it, or in Bypass mode. Prompt injection through content Claude reads
  is a real risk of any coding agent; Switchboard's approvals are the mitigation, not a guarantee.

**Of interest**

- Ways into the coordinator or a runner without an allowed Tailscale identity or a valid token.
- Ways to make a runner start `claude` outside its allowlisted folders, with arguments of the caller's choosing, or to
  write files outside a project's uploads folder.
- Ways for a router or task to act beyond its limits (for example a task approving its own permission requests).
- Secrets or Claude output leaking into logs, push notifications or other users' views.
