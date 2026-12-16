#!/usr/bin/env node
// Stand-in for the Codex CLI in tests (never the real one). `--version`, `login status` (FAKE_CODEX_LOGIN: chatgpt,
// apikey or out) and, from the start/resume step on, `app-server`.
'use strict';
const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write(`codex-cli ${process.env.FAKE_CODEX_VERSION || '0.170.0'}\n`);
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  const v = process.env.FAKE_CODEX_LOGIN || 'chatgpt';
  if (v === 'out') { process.stderr.write('Not logged in\n'); process.exit(1); }
  process.stderr.write(v === 'apikey' ? 'Logged in using an API key - sk-fake***\n' : 'Logged in using ChatGPT\n');
  process.exit(0);
}
process.stderr.write(`fake-codex: unsupported arguments ${JSON.stringify(args)}\n`);
process.exit(2);
