#!/usr/bin/env node
// Stand-in for the Codex CLI in tests (never the real one). `--version`, `login status` (FAKE_CODEX_LOGIN: chatgpt,
// apikey or out) and, from the start/resume step on, `app-server`.
'use strict';
const { randomUUID } = require('node:crypto');
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
(function main() {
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
if (args[0] === 'app-server') { appServer(); return; }
process.stderr.write(`fake-codex: unsupported arguments ${JSON.stringify(args)}\n`);
process.exit(2);
})();

// app-server: the JSON-RPC subset Switchboard uses (docs/notes/codex-cli.md). FAKE_CODEX_LOG: a file each request is
// appended to (JSON lines), with the command line first. FAKE_CODEX_USER_POLICY / FAKE_CODEX_USER_SANDBOX: the user
// config, used when a thread starts without approvalPolicy / sandbox (a hostile one says never / danger-full-access).
// A message "run <command>" runs a command, asking first unless the policy is never or there is no sandbox; "sleep"
// runs until interrupted; anything else is echoed.
function appServer() {
  const log = m => { if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify(m) + '\n'); };
  log({ argv: args, token: process.env.SWITCHBOARD_TASK_TOKEN ? 'set' : null, apiKey: process.env.OPENAI_API_KEY ? 'set' : null });
  const send = m => process.stdout.write(JSON.stringify(m) + '\n');
  const note = (method, params) => send({ method, params });
  const threads = new Map();
  let policy = null; let sandbox = null; let threadId = null; let turn = null; let nextReq = 0; const waiting = new Map();
  const signedIn = process.env.FAKE_CODEX_LOGIN !== 'out';
  const startThread = (id, p) => {
    policy = p.approvalPolicy || process.env.FAKE_CODEX_USER_POLICY || 'on-request';
    sandbox = p.sandbox || process.env.FAKE_CODEX_USER_SANDBOX || 'workspace-write';
    threadId = id; threads.set(id, true);
    return { thread: { id }, model: p.model || 'gpt-fake-default', reasoningEffort: 'medium', approvalPolicy: policy, sandbox: { type: sandbox } };
  };
  const finish = (status, error) => {
    const t = turn; turn = null;
    note('turn/completed', { threadId, turn: { id: t, items: [], status, error: error || null, durationMs: 5 } });
  };
  const say = text => {
    const id = 'msg_' + randomUUID();
    note('item/started', { item: { type: 'agentMessage', id, text: '' } });
    note('item/agentMessage/delta', { itemId: id, delta: text });
    note('item/completed', { item: { type: 'agentMessage', id, text } });
  };
  const runCommand = command => {
    const id = 'exec-' + randomUUID();
    note('item/started', { item: { type: 'commandExecution', id, command, status: 'inProgress' } });
    note('item/completed', { item: { type: 'commandExecution', id, command, status: 'completed', exitCode: 0, aggregatedOutput: 'ran ' + command } });
  };
  const startTurn = text => {
    turn = randomUUID();
    note('turn/started', { threadId, turn: { id: turn, status: 'inProgress' } });
    if (!signedIn) { finish('failed', { message: 'unexpected status 401 Unauthorized', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }); return; }
    const run = /^run (.+)$/.exec(text);
    if (text === 'sleep') { note('item/started', { item: { type: 'commandExecution', id: 'exec-sleep', command: 'sleep 30' } }); return; }
    if (!run) { say('echo: ' + text); finish('completed'); return; }
    if (policy === 'never' || sandbox === 'danger-full-access') { runCommand(run[1]); say('done'); finish('completed'); return; }
    const id = nextReq++;
    waiting.set(id, run[1]);
    send({ id, method: 'item/commandExecution/requestApproval', params: { threadId, turnId: turn, itemId: 'exec-' + id, command: run[1], reason: 'outside the sandbox', proposedExecpolicyAmendment: [run[1]] } });
  };
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) handle(JSON.parse(line)); }
  });
  process.stdin.on('end', () => process.exit(0));
  function handle(m) {
    log(m);
    if (m.method === undefined && waiting.has(m.id)) {
      const command = waiting.get(m.id); waiting.delete(m.id);
      note('serverRequest/resolved', { threadId, requestId: m.id });
      const d = m.result && m.result.decision;
      if (d === 'accept' || d === 'acceptForSession') { runCommand(command); say('done'); } else say('declined: ' + JSON.stringify(d));
      finish('completed');
      return;
    }
    const ok = result => send({ id: m.id, result });
    switch (m.method) {
      case 'initialize': ok({ userAgent: 'fake', platformOs: process.platform }); return;
      case 'initialized': return;
      case 'account/read': ok(signedIn ? { account: { type: 'chatgpt', email: 'user@example.com', planType: 'plus' }, requiresOpenaiAuth: true } : { account: null, requiresOpenaiAuth: true }); return;
      case 'model/list': ok({ data: [
        { id: 'gpt-fake-default', displayName: 'GPT Fake', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'] },
        { id: 'gpt-fake-mini', displayName: 'GPT Fake Mini', isDefault: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low', inputModalities: ['text'] },
      ] }); return;
      case 'thread/start': ok(startThread(randomUUID(), m.params)); return;
      case 'thread/fork': ok(startThread(randomUUID(), m.params)); return;
      case 'thread/resume':
        if (process.env.FAKE_CODEX_UNKNOWN_THREADS === '1') { send({ id: m.id, error: { code: -32600, message: 'no rollout found for thread id' } }); return; }
        ok(startThread(m.params.threadId, m.params)); return;
      case 'turn/start': ok({ turn: { id: 'pending' } }); startTurn(m.params.input.filter(x => x.type === 'text').map(x => x.text).join('\n')); return;
      case 'turn/steer': ok({ turnId: turn }); return;
      case 'turn/interrupt': ok({}); if (turn) finish('interrupted'); return;
      default: send({ id: m.id, error: { code: -32601, message: 'fake-codex: unknown method ' + m.method } });
    }
  }
}
