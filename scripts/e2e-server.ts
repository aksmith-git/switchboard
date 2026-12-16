// The server the Playwright tests run against: two in-process test runners with the fake Claude (pc with the project
// "demo", mac with "ios", "website" and router sessions) and a coordinator serving the built web app. In front of it, a small
// proxy on 127.0.0.1:7795 adds the login header to every request and WebSocket upgrade, as tailscale serve does in
// production. Playwright starts it (packages/web/playwright.config.ts) after `npm run build:web`. It never starts the
// real Claude.
import { request as httpRequest, createServer } from 'node:http';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { buildApi } from '../packages/coordinator/src/api/server.ts';
import { startCoordinator } from '../packages/coordinator/test/coordinator.ts';
import { startTestRunner } from '../packages/coordinator/test/runners.ts';

const PROXY_PORT = 7795;
const API_PORT = 7796;
const LOGIN = 'e2e@example.com';

const pc = await startTestRunner('pc', { projects: ['demo'], account: { signedInAs: 'work@example.com' } });
// The mac has a second project, so the project picker has a choice to make (plan 7 P5). The pc keeps one: an `@pc …`
// message with no task yet starts in the machine's only project, which the other tests rely on.
const mac = await startTestRunner('mac', { projects: ['ios', 'website'], router: true, account: { signedInAs: 'personal@example.com', token: true } });
// GPT tasks (the fake Codex): the pc can run them; the mac's Codex is signed out, so the app says what to do there.
mac.codex = { ...mac.codex, signedIn: false };
// Existing Claude Code sessions for Recent sessions: two on the pc's "demo", the newer one changed just now (so it is
// probably open elsewhere and only Continue works), and none on the mac's "ios".
pc.writeSession('demo', '0b9c3f8e-6a1d-4c2b-9e7f-1a2b3c4d5e01', ['Tidy the README', 'Also fix the typo in the intro'], 90);
pc.writeSession('demo', '0b9c3f8e-6a1d-4c2b-9e7f-1a2b3c4d5e02', ['Look at the failing test'], 0);
// A made-up Codex session on the pc's "demo" for Import chats, half an hour old, with its title in Codex's index.
pc.writeCodexSession('demo', '0199a000-0000-7000-8000-0000000000c1', ['Add a dark mode toggle', 'Added a toggle under Settings, Appearance.'], 30, 'Dark mode toggle');
// It stays "open elsewhere" (changed in the last 2 minutes) however long the run takes, as a session open in VS Code
// would: written again every 30 s.
const openElsewhere = setInterval(() => pc.writeSession('demo', '0b9c3f8e-6a1d-4c2b-9e7f-1a2b3c4d5e02', ['Look at the failing test'], 0), 30_000);
const c = await startCoordinator([pc, mac]);
const app = await buildApi(c, { allowedLogins: [LOGIN], vapidPublicKey: null, webDir: resolve(import.meta.dirname, '../packages/web/dist') });
await app.listen({ host: '127.0.0.1', port: API_PORT });
c.routers.mcpUrl = `http://127.0.0.1:${API_PORT}/mcp`;
// Tasks get their own MCP server too, so a test can have one call start_task (a message of `mcp start_task {…}` lines).
c.tasks.mcpUrl = () => `http://127.0.0.1:${API_PORT}/mcp/task`;

const proxy = createServer((req, res) => {
  const upstream = httpRequest({ host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url, headers: { ...req.headers, 'tailscale-user-login': LOGIN } }, up => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on('error', () => { res.writeHead(502).end(); });
  req.pipe(upstream);
});
proxy.on('upgrade', (req, socket, head) => {
  const upstream = connect(API_PORT, '127.0.0.1', () => {
    const headers = { ...req.headers, 'tailscale-user-login': LOGIN };
    const lines = Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v.map(x => `${k}: ${x}`) : v === undefined ? [] : [`${k}: ${v}`]));
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
await new Promise<void>(r => proxy.listen(PROXY_PORT, '127.0.0.1', r));
console.log(`e2e server on http://127.0.0.1:${PROXY_PORT}`);

const stop = async () => {
  clearInterval(openElsewhere);
  proxy.close();
  await app.close();
  await c.close();
  await pc.stop();
  await mac.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
