// The real runner process manager with the real Codex CLI: one short turn and one resumed turn, in a temp folder with
// made-up content. Uses a little of the ChatGPT plan. `npm run test:live:codex`. Prints only states and checks, never
// the model's text beyond the expected words.
import { mkdirSync, mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexDriver } from '../packages/runner/src/agents/codex.ts';
import { findCodex } from '../packages/runner/src/codexLocator.ts';
import { ProcManager } from '../packages/runner/src/procManager.ts';

const root = mkdtempSync(join(tmpdir(), 'sb-codex-smoke-'));
const project = join(root, 'demo');
mkdirSync(project);
const install = await findCodex({ configured: process.env.CODEX_PATH ?? null, platform: process.platform, env: process.env, home: homedir() });
if (!install) { console.error('No Codex CLI found.'); process.exit(1); }
console.log(`Codex ${install.version}`);
const pm = new ProcManager({
  dataDir: join(root, 'data'), locator: { get: async () => null }, resolveProject: () => project, routerDir: null,
  env: process.env, platform: process.platform, drivers: { codex: new CodexDriver({ get: async () => install }) },
});
await pm.recover();

const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: '' });
async function turn(procId: string, text: string): Promise<Record<string, unknown>> {
  const lines: string[] = [];
  const a = pm.attach(procId, 1, (_s, l) => lines.push(l));
  lines.push(...a.replay.map(r => r.line));
  const before = lines.filter(l => l.includes('"type":"result"')).length;
  pm.send(procId, user(text));
  const until = Date.now() + 180_000;
  while (lines.filter(l => l.includes('"type":"result"')).length === before) {
    if (Date.now() > until) throw new Error('no result in 3 minutes');
    await new Promise(r => setTimeout(r, 200));
  }
  a.unsubscribe();
  return JSON.parse(lines.filter(l => l.includes('"type":"result"')).at(-1)!) as Record<string, unknown>;
}

let failed = false;
const check = (name: string, ok: boolean) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed = true; };
try {
  const first = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' });
  check('thread id is a UUID', /^[0-9a-f-]{36}$/.test(first.sessionId));
  const r1 = await turn(first.procId, 'Reply with exactly the word: pong');
  check('first turn succeeds', r1.is_error === false);
  check('first reply is pong', /pong/i.test(String(r1.result)));
  await pm.kill(first.procId, 5000);
  const second = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex', resumeSessionId: first.sessionId });
  check('resume keeps the thread', second.sessionId === first.sessionId);
  const r2 = await turn(second.procId, 'What single word did you reply with before? Answer with just that word.');
  check('resumed turn remembers', r2.is_error === false && /pong/i.test(String(r2.result)));
  await pm.kill(second.procId, 5000);
} catch (e) {
  console.error(String(e));
  failed = true;
} finally {
  await pm.shutdown();
}
process.exit(failed ? 1 : 0);
