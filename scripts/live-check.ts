// Checks a deployed Switchboard end to end (spec section 12; docs/notes/live-checks.md):
//   npm run test:live:deploy                    from any machine, through the app address (tailscale serve adds the login)
//   npm run test:live:deploy -- --task          also runs one haiku turn on every online machine (a few cents)
//   node ~/Switchboard/current/scripts/live-check.ts --local [--task]
//                                               on the hub, straight to 127.0.0.1:7700 with the login from the config
// It prints each machine's state, Claude version and projects, and exits 1 if a machine is not online or a turn fails.
// The tasks it starts are stopped afterwards; they stay in a thread called "Deploy check", which the app lists under
// "Started by a script" (it does not send the web app's client header). It prints no Claude output.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { MachineStatus, TaskEvent, TaskInfo, ThreadInfo } from '@switchboard/protocol';

const local = process.argv.includes('--local');
const runTask = process.argv.includes('--task');
const home = join(homedir(), '.switchboard');
const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(home, file), 'utf8')) as T;

const coordinator = local ? readJson<{ access?: string; listen?: string; allowedLogins?: string[] }>('coordinator.json') : null;
const base = coordinator ? `http://${coordinator.listen ?? '127.0.0.1:7700'}` : readJson<{ app: string }>('deploy.json').app;
// A local-only coordinator takes no login header (it refuses one); a tailnet hub, reached directly, needs an allowed one.
const login: Record<string, string> = coordinator && coordinator.access !== 'local' ? { 'tailscale-user-login': coordinator.allowedLogins?.[0] ?? '' } : {};

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Fastify refuses a JSON content type with an empty body, so the header goes only with a body.
  const headers = body === undefined ? login : { ...login, 'content-type': 'application/json' };
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

let failed = false;
console.log(`Switchboard at ${base}`);
const machines = await api<MachineStatus[]>('GET', '/api/machines');
for (const m of machines) {
  console.log(`  ${m.name}: ${m.state}${m.detail ? ` (${m.detail})` : ''}, ${m.os ?? '?'}, runner ${m.runnerVersion ?? '?'}, Claude ${m.claudeVersion ?? '?'}, `
    + `projects ${m.projects.join(', ') || 'none'}${m.routerCapable ? ', hosts routers' : ''}, busy ${m.busy}`);
  if (m.state !== 'online') failed = true;
}

const busy = new Set<TaskInfo['state']>(['queued', 'held', 'starting', 'working']);
if (runTask) {
  const thread = (await api<ThreadInfo[]>('GET', '/api/threads')).find(t => t.title === 'Deploy check' && t.startedBy === 'script')
    ?? await api<ThreadInfo>('POST', '/api/threads', { title: 'Deploy check' });
  for (const m of machines.filter(x => x.state === 'online' && x.projects.length > 0)) {
    const started = Date.now();
    let task = await api<TaskInfo>('POST', `/api/threads/${thread.id}/tasks`, {
      machine: m.name, project: m.projects[0], prompt: 'Reply with the single word ok.', model: 'haiku', title: `Deploy check on ${m.name}`,
    });
    while (busy.has(task.state) && Date.now() - started < 180_000) {
      await new Promise(r => setTimeout(r, 1000));
      task = await api<TaskInfo>('GET', `/api/tasks/${task.id}`);
    }
    const { events } = await api<{ events: TaskEvent[] }>('GET', `/api/tasks/${task.id}/events?after=0&limit=500`);
    const turn = events.map(e => e.body).find(b => b.type === 'turn_done');
    const ok = turn?.type === 'turn_done' && !turn.isError;
    console.log(`  ${m.name} turn: ${ok ? 'ok' : 'FAILED'} (state ${task.state}${turn?.type === 'turn_done' ? `, $${turn.costUsd.toFixed(4)}` : ''}, ${((Date.now() - started) / 1000).toFixed(1)} s)`);
    if (!ok) failed = true;
    await api<TaskInfo>('POST', `/api/tasks/${task.id}/stop`).catch(() => {});
  }
}

console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
