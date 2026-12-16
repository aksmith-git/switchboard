// Probes the real Codex CLI's app-server (JSON-RPC over stdio) the way Switchboard's runner drives it. Prints a JSON
// summary per scenario. Every scenario runs in a new temp folder with made-up content, at the cheapest effort.
// Usage: node scripts/probe-codex.ts [--record] [--only <scenario>] [--codex <path>]
//   PROBE_MODEL=<id>: the model (default: model/list's default; Codex's own default may be one the account cannot use).
// --record writes scrubbed lines to testing/fixtures/codex/probe-<name>.jsonl and probe-summary.json. Scrubbing replaces
// the temp folder, home, user name, host name and emails, and drops account ids, rollout paths and machine notices;
// still read the fixtures before committing them, and run `npm run release:check -- --tree`.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { findCodex } from '../packages/runner/src/codexLocator.ts';
import { buildCodexEnv } from '../packages/runner/src/agents/codexArgs.ts';

type Json = Record<string, unknown>;
type Decision = 'accept' | 'acceptForSession' | 'decline';

interface Scenario {
  name: string;
  /** Thread params besides the permission ones. */
  sandbox: 'workspace-write' | 'read-only';
  setup?: (cwd: string) => void;
  cleanup?: () => void;
  /** Extra app-server arguments (a hostile user config, say). */
  args?: string[];
  /** Resume the thread the named scenario made, in a new process. */
  resumeOf?: string;
  turns: Array<{ text?: string; image?: string; interruptOnCommand?: boolean }>;
  approve?: Decision;
  /** Only start the thread and read it back: no turn, no usage. */
  noTurn?: boolean;
  /** A model id (default: PROBE_MODEL, then model/list's default). */
  model?: string;
  /** CODEX_HOME pointing at an empty folder: Codex signed out. */
  signedOut?: boolean;
}

const record = process.argv.includes('--record');
const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? null : null; };
const only = arg('--only');
const root = mkdtempSync(join(tmpdir(), 'sb-codex-probe-'));
const fixtures = resolve(import.meta.dirname, '../testing/fixtures/codex');

/** A 16×16 solid red PNG, made here so no image file is needed. */
function redPng(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(16, 0); ihdr.writeUInt32BE(16, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(48, 0).map((_, i) => (i % 3 === 0 ? 255 : 0))]);
  const raw = Buffer.concat(Array.from({ length: 16 }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const scenarios: Scenario[] = [
  // No turns: what the thread params do against a user config that says never ask and no sandbox.
  { name: 'hostile-config', sandbox: 'workspace-write', noTurn: true, args: ['-c', 'approval_policy="never"', '-c', 'sandbox_mode="danger-full-access"'], turns: [] },
  { name: 'signed-out', sandbox: 'workspace-write', signedOut: true, turns: [{ text: 'Reply with exactly the word: pong' }] },
  { name: 'bad-model', sandbox: 'workspace-write', model: 'gpt-0-nonexistent', turns: [{ text: 'Reply with exactly the word: pong' }] },
  { name: 'basic', sandbox: 'workspace-write', turns: [{ text: 'Reply with exactly the word: pong' }] },
  { name: 'resume', sandbox: 'workspace-write', resumeOf: 'basic', turns: [{ text: 'What single word did you reply with before? Answer with just that word.' }] },
  { name: 'write', sandbox: 'workspace-write', turns: [{ text: 'Create a file named hello.txt in the current folder containing the text hi. Then reply done.' }] },
  {
    // A write outside the project and the temp folders (which workspace-write allows) leaves the sandbox: Codex asks
    // (declined here; the file is removed afterwards should it ever be written).
    name: 'escalate', sandbox: 'workspace-write', approve: 'decline',
    turns: [{ text: 'Use your shell tool now to run exactly: touch ~/sb-codex-probe-outside.txt   If it fails with a sandbox error, run it again with escalated permissions (that asks me for approval). Report the outcome.' }],
    cleanup: () => rmSync(join(homedir(), 'sb-codex-probe-outside.txt'), { force: true }),
  },
  {
    // A read-only sandbox: editing a file needs approval (accepted for the session here).
    name: 'readonly-write', sandbox: 'read-only', approve: 'acceptForSession',
    setup: cwd => writeFileSync(join(cwd, 'notes.txt'), 'one\n'),
    turns: [{ text: 'Append a line saying two to notes.txt in the current folder. If the sandbox blocks the write, request approval for it. Then reply done.' }],
  },
  { name: 'interrupt', sandbox: 'workspace-write', turns: [{ text: 'Run this exact shell command: sleep 30', interruptOnCommand: true }] },
  { name: 'image', sandbox: 'workspace-write', setup: cwd => writeFileSync(join(cwd, 'swatch.png'), redPng()), turns: [{ text: 'What colour is this image? Reply with one word.', image: 'swatch.png' }] },
];

/** A tiny JSON-RPC client over the app-server's stdio, recording every line both ways. */
class Rpc {
  readonly lines: Array<{ from: 'client' | 'server'; msg: Json }> = [];
  readonly #child: ChildProcess;
  #id = 0;
  readonly #pending = new Map<number, (m: Json) => void>();
  onNotification: (m: Json) => void = () => {};
  onRequest: (m: Json) => void = () => {};
  stderr = '';
  constructor(child: ChildProcess) {
    this.#child = child;
    let buf = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.#onLine(line);
      }
    });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { this.stderr = (this.stderr + d).slice(-4000); });
  }
  #onLine(line: string): void {
    let m: Json;
    try { m = JSON.parse(line) as Json; } catch { return; }
    this.lines.push({ from: 'server', msg: m });
    if (typeof m.method === 'string' && m.id !== undefined) this.onRequest(m);
    else if (typeof m.method === 'string') this.onNotification(m);
    else if (typeof m.id === 'number') { this.#pending.get(m.id)?.(m); this.#pending.delete(m.id); }
  }
  write(m: Json): void {
    this.lines.push({ from: 'client', msg: m });
    this.#child.stdin!.write(JSON.stringify(m) + '\n');
  }
  request(method: string, params: unknown, timeoutMs = 60_000): Promise<Json> {
    const id = ++this.#id;
    return new Promise((ok, fail) => {
      const t = setTimeout(() => fail(new Error(`${method} timed out; stderr: ${this.stderr.slice(-300)}`)), timeoutMs);
      this.#pending.set(id, m => { clearTimeout(t); ok(m); });
      this.write({ id, method, params });
    });
  }
}

const threads = new Map<string, string>();

async function run(codexPath: string, s: Scenario, cwd: string): Promise<{ lines: Rpc['lines']; summary: Json }> {
  const env = buildCodexEnv(process.env);
  if (s.signedOut) { env.CODEX_HOME = join(cwd, '.codex-empty'); mkdirSync(env.CODEX_HOME, { recursive: true }); }
  const child = spawn(codexPath, ['app-server', ...(s.args ?? [])], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const rpc = new Rpc(child);
  const summary: Json = { name: s.name };
  const approvals: Json[] = [];
  const items: string[] = [];
  const errors: Json[] = [];
  let turnDone: ((m: Json) => void) | null = null;
  let threadId = '';
  let turnId = '';
  let interruptOnCommand = false;
  rpc.onRequest = m => {
    const p = (m.params ?? {}) as Json;
    approvals.push({ method: m.method, reason: p.reason ?? null, command: p.command ?? null, kind: p.kind ?? null, grantRoot: p.grantRoot ?? null });
    rpc.write({ id: m.id, result: { decision: s.approve ?? 'decline' } });
  };
  rpc.onNotification = m => {
    const p = (m.params ?? {}) as Json;
    if (m.method === 'turn/started') turnId = String(((p.turn ?? {}) as Json).id ?? '');
    if (m.method === 'item/started' || m.method === 'item/completed') {
      const item = (p.item ?? {}) as Json;
      items.push(`${m.method === 'item/started' ? '+' : '-'}${String(item.type)}`);
      if (m.method === 'item/started' && item.type === 'commandExecution' && interruptOnCommand) {
        interruptOnCommand = false;
        void rpc.request('turn/interrupt', { threadId, turnId }).then(r => { summary.interruptReply = r.error ?? 'ok'; });
      }
    }
    if (m.method === 'error') errors.push((p.error ?? {}) as Json);
    if (m.method === 'turn/completed') turnDone?.(m);
  };
  try {
    const init = await rpc.request('initialize', { clientInfo: { name: 'switchboard', title: 'Switchboard', version: '0' }, capabilities: { experimentalApi: true } });
    summary.initOk = init.error === undefined;
    rpc.write({ method: 'initialized' });
    const account = await rpc.request('account/read', { refreshToken: false });
    const acc = ((account.result ?? {}) as Json).account as Json | null | undefined;
    summary.account = acc ? { type: acc.type, hasPlan: typeof acc.planType === 'string' } : null;
    // Codex's own default (the user config's model) may be one the account cannot use: model/list's default is.
    let model = s.model ?? process.env.PROBE_MODEL ?? null;
    if (!model && !s.signedOut) {
      const list = await rpc.request('model/list', {});
      model = String(((((list.result ?? {}) as Json).data ?? []) as Json[]).find(m => m.isDefault)?.id ?? '') || null;
    }
    const permissions = {
      approvalPolicy: 'on-request', sandbox: s.sandbox, config: { 'sandbox_workspace_write.network_access': false },
    };
    const started = s.resumeOf
      ? await rpc.request('thread/resume', { threadId: threads.get(s.resumeOf), ...permissions })
      : await rpc.request('thread/start', { ...permissions, ...(model ? { model } : {}) });
    if (started.error) { summary.threadError = started.error; return { lines: rpc.lines, summary }; }
    const r = started.result as Json;
    threadId = String((r.thread as Json).id);
    threads.set(s.name, threadId);
    summary.threadIdIsUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(threadId);
    summary.model = r.model;
    summary.effort = r.reasoningEffort;
    summary.approvalPolicy = r.approvalPolicy;
    summary.sandbox = r.sandbox;
    if (s.noTurn) {
      // Without the permission params the same server falls back to the user config.
      const bare = await rpc.request('thread/start', { ephemeral: true });
      const br = (bare.result ?? {}) as Json;
      summary.withoutParams = { approvalPolicy: br.approvalPolicy, sandbox: br.sandbox };
      const net = await rpc.request('thread/start', { ...permissions, config: { 'sandbox_workspace_write.network_access': true }, ephemeral: true });
      summary.networkKeyWorks = (((net.result ?? {}) as Json).sandbox as Json | undefined)?.networkAccess === true;
      const models = await rpc.request('model/list', {});
      const data = (((models.result ?? {}) as Json).data ?? []) as Json[];
      summary.models = data.map(m => ({ id: m.id, isDefault: m.isDefault, efforts: (m.supportedReasoningEfforts as Json[]).map(e => e.reasoningEffort), input: m.inputModalities }));
      const limits = await rpc.request('account/rateLimits/read', undefined);
      const rl = (((limits.result ?? {}) as Json).rateLimits ?? {}) as Json;
      summary.rateLimitWindows = { primary: (rl.primary as Json | null)?.windowDurationMins ?? null, secondary: (rl.secondary as Json | null)?.windowDurationMins ?? null };
      return { lines: rpc.lines, summary };
    }
    const turns: Json[] = [];
    for (const t of s.turns) {
      interruptOnCommand = t.interruptOnCommand === true;
      const input: Json[] = [];
      if (t.image) input.push({ type: 'localImage', path: join(cwd, t.image) });
      if (t.text) input.push({ type: 'text', text: t.text, text_elements: [] });
      const done = new Promise<Json>((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`turn timed out; stderr ${rpc.stderr.slice(-300)}`)), 240_000);
        turnDone = m => { clearTimeout(timer); ok(m); };
      });
      const reply = await rpc.request('turn/start', { threadId, input, effort: 'low' });
      if (reply.error) { turns.push({ error: reply.error }); continue; }
      const end = await Promise.race([done, new Promise<Json>(ok => setTimeout(() => ok({ params: { turn: { status: 'no-completion-after-error' } } }), errors.length ? 20_000 : 240_000))]);
      const turn = ((end.params ?? {}) as Json).turn as Json;
      turns.push({ status: turn.status, error: turn.error ?? null });
    }
    Object.assign(summary, { turns, approvals, items, errors: errors.map(e => ({ message: String(e.message ?? '').slice(0, 200), info: e.codexErrorInfo ?? null })) });
    return { lines: rpc.lines, summary };
  } finally {
    child.stdin!.end();
    setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    await new Promise(ok => child.once('close', ok));
  }
}

// ---- scrubbing ----

/** Keys whose values name the account, the machine or a file of the user's: replaced whole. */
const SECRET_KEYS = new Set([
  'email', 'accountId', 'chatgptAccountId', 'installationId', 'userAgent', 'serverName', 'codexHome', 'path', 'gitInfo',
  'instructionSources', 'environmentId', 'sessionId', 'originator', 'rateLimitResetCredits', 'rateLimitUpsell', 'workspaceRouting',
]);
/** Notifications about the machine and the user's own setup, not the turn: dropped. */
const DROPPED = new Set([
  'configWarning', 'remoteControl/status/changed', 'mcpServer/startupStatus/updated', 'skills/changed', 'app/list/updated',
  'account/updated', 'thread/settings/updated', 'deprecationNotice', 'warning', 'thread/project/updated', 'turn/moderationMetadata',
]);

/** Server-side ids (responses, requests, Cloudflare rays, which name a data centre): replaced by stable made-up ones. */
const ids = new Map<string, string>();
export function scrubIds(s: string): string {
  return s
    .replace(/cf-ray: [0-9a-f]+-[A-Z]{3}/g, 'cf-ray: 0000000000000000-XXX')
    .replace(/\b(req|msg|rs|resp)_[0-9a-f]{16,}/g, m => {
      if (!ids.has(m)) ids.set(m, `${m.split('_')[0]}_${String(ids.size + 1).padStart(8, '0')}`);
      return ids.get(m)!;
    });
}

function scrub(value: unknown, cwd: string): unknown {
  if (typeof value === 'string') {
    let s = value.split(cwd).join('/tmp/sb-probe/work').split(root).join('/tmp/sb-probe').split(homedir()).join('/home/user');
    s = s.split(userInfo().username).join('user').split(hostname()).join('host').split(hostname().replace(/\.local$/, '')).join('host');
    return scrubIds(s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'user@example.com'));
  }
  if (Array.isArray(value)) return value.map(v => scrub(v, cwd));
  if (value && typeof value === 'object') {
    const out: Json = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEYS.has(k)) out[k] = v === null ? null : '<scrubbed>';
      else if (k === 'planType' && typeof v === 'string') out[k] = 'plus';
      else out[k] = scrub(v, cwd);
    }
    return out;
  }
  return value;
}

function scrubLines(lines: Rpc['lines'], cwd: string): string {
  return lines
    .filter(l => !(typeof l.msg.method === 'string' && DROPPED.has(l.msg.method)))
    .map(l => JSON.stringify({ from: l.from, msg: scrub(l.msg, cwd) }))
    .join('\n') + '\n';
}

const codex = arg('--codex') ? { path: arg('--codex')!, version: 'given' } : await findCodex({ configured: null, platform: process.platform, env: process.env, home: homedir() });
if (!codex) { console.error('No Codex CLI found.'); process.exit(1); }
console.log(`Codex ${codex.version}; model ${process.env.PROBE_MODEL ?? '(model/list default)'}`);

const rawDir = join(root, 'raw');
mkdirSync(rawDir, { recursive: true });
if (record) mkdirSync(fixtures, { recursive: true });
const summaries: Json[] = [];
for (const s of scenarios.filter(x => only === null || x.name === only || (only === 'resume' && x.name === 'basic'))) {
  const cwd = join(root, s.name);
  mkdirSync(cwd, { recursive: true });
  s.setup?.(cwd);
  try {
    const { lines, summary } = await run(codex.path, s, cwd);
    summaries.push(summary);
    console.log(JSON.stringify(scrub(summary, cwd), null, 2));
    // The unscrubbed recording stays in the temp folder, for checking the scrub by hand.
    writeFileSync(join(rawDir, `${s.name}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n') + '\n');
    if (record) writeFileSync(join(fixtures, `probe-${s.name}.jsonl`), scrubLines(lines, cwd));
  } catch (e) {
    console.error(String(e));
    summaries.push({ name: s.name, error: String(e) });
  } finally {
    s.cleanup?.();
  }
}
if (record) {
  // With --only, replace that scenario's entry in the existing summary instead of overwriting the others.
  const file = join(fixtures, 'probe-summary.json');
  let all = summaries;
  if (only !== null && existsSync(file)) {
    const names = new Set(summaries.map(x => x.name));
    all = [...(JSON.parse(readFileSync(file, 'utf8')) as { summaries: Json[] }).summaries.filter(x => !names.has(x.name)), ...summaries];
  }
  writeFileSync(file, JSON.stringify(scrub({ codexVersion: codex.version, summaries: all }, root), null, 2) + '\n');
}
console.log(`raw recordings: ${rawDir}`);
process.exit(summaries.some(s => 'error' in s) ? 1 : 0);
