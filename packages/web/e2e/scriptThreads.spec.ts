import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { directTask, expandInTree, machinesOnline, newThread, taskState, WEB } from './helpers.ts';

// Threads and tasks made by a script (a REST call without the app's client header) sit apart under "Started by a
// script" until the user keeps them; a task another task started (its start_task tool, after the user says Yes on the
// starting task's card) says which task started it, in its tab, in the tree and in the router's task list.

const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
const row = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${esc(title)}`) });

/**
 * An API client that is not the app: what it makes is a script's. The config's extraHTTPHeaders may reach a new context
 * too, so it overrides the header with a value that is not the app's.
 */
async function scriptClient(
  playwright: { request: { newContext: (o: { baseURL: string; extraHTTPHeaders: Record<string, string> }) => Promise<APIRequestContext> } },
  baseURL: string | undefined,
) {
  return playwright.request.newContext({ baseURL: baseURL ?? 'http://127.0.0.1:7795', extraHTTPHeaders: { 'x-switchboard-client': 'a-script' } });
}

test.describe('desktop', () => {
  test.use(DESKTOP);

  test("a script's thread sits under Started by a script until Keep as my thread", async ({ page, playwright, baseURL }) => {
    const script = await scriptClient(playwright, baseURL);
    const res = await script.post('/api/threads', { data: { title: 'Scripted nightly' } });
    expect(res.ok()).toBe(true);
    const made = (await res.json()) as { id: string; startedBy?: string };
    expect(made.startedBy).toBe('script');
    const id = made.id;
    await newThread(page, 'Mine not scripted');
    // A script's message to the thread is marked as one.
    expect((await script.post(`/api/threads/${id}/messages`, { data: { text: '@pc scripted hello' } })).ok()).toBe(true);
    await script.dispose();

    await page.goto('/');
    await machinesOnline(page);
    const header = tree(page).locator('.tree-section-script');
    await expect(header).toContainText('Started by a script');
    await expect(header).toContainText('without the app');
    // The script's thread is in that section, the user's is not.
    const section = tree(page).locator('div[role="none"]').filter({ has: page.locator('.tree-section-script') });
    await expect(section.getByRole('treeitem', { name: /^Scripted nightly/ })).toBeVisible();
    await expect(section.getByRole('treeitem', { name: /^Mine not scripted/ })).toHaveCount(0);
    await expect(row(page, 'Mine not scripted')).toBeVisible();

    // Its message and its task say a script sent and started them.
    await row(page, 'Scripted nightly').click();
    await expect(page.locator('.msg-target.msg-script').first()).toHaveText('from a script');
    const taskRow = page.locator('.task-row').filter({ hasText: 'scripted hello' });
    await expect(taskRow.locator('.task-row-origin')).toHaveText('started by a script');
    await taskRow.click();
    await expect(page.locator('section.pane-task .task-origin')).toContainText('Started by a script');

    // Keep as my thread: it leaves the section, which goes away with nothing in it.
    await row(page, 'Scripted nightly').click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Thread actions' });
    await expect(menu.getByRole('menuitem', { name: 'Pin' })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: /Keep as my thread/ }).click();
    await expect(section.getByRole('treeitem', { name: /^Scripted nightly/ })).toHaveCount(0);
    await expect(row(page, 'Scripted nightly')).toBeVisible();
    await expect.poll(async () => ((await (await page.request.get(`/api/threads/${id}`)).json()) as { thread: { startedBy?: string } }).thread.startedBy ?? 'user')
      .toBe('user');
    // The user's own threads have no Keep as my thread.
    await row(page, 'Mine not scripted').click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Pin' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Keep as my thread/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('a task asks to start another: the card, Yes, and the new task names its starter', async ({ page }) => {
    const threadId = await newThread(page, 'Parent and child');
    const parent = await directTask(page, threadId, 'lead task');
    await taskState(page, parent, 'idle');
    const ask = { machine: 'pc', project: 'demo', title: 'Child job', prompt: 'Check the docs\nthen report back' };
    expect((await page.request.post(`/api/tasks/${parent}/messages`, { data: { text: `mcp start_task ${JSON.stringify(ask)}` }, headers: WEB })).ok()).toBe(true);

    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/${parent}`);
    await machinesOnline(page);
    const card = page.locator('section.pane-task').getByRole('region', { name: 'Start a new task?' });
    await expect(card).toContainText('Asked by lead task on pc/demo');
    await expect(card.locator('.start-task-facts')).toContainText('Machinepc');
    await expect(card.locator('.start-task-facts')).toContainText('Projectdemo');
    await expect(card.locator('.start-task-facts')).toContainText('ModeAuto');
    await expect(card.locator('.start-task-prompt')).toHaveText('Check the docs\nthen report back');
    await expect(card.locator('.start-task-bypass')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Always' })).toHaveCount(0);
    // The Needs you list names it.
    await expect(page.locator('.needs-text').filter({ hasText: 'Start a task on pc/demo: Child job' }).first()).toBeAttached();

    await page.locator('section.pane-task .breadcrumb').click();
    await page.keyboard.press('2');
    await expect(page.locator('.card-closed').filter({ hasText: 'Start task: Child job' })).toContainText('Started');

    // The child is in the tree under its starter, marked, and its tab names the starter as a link back.
    let child = '';
    await expect.poll(async () => {
      const tasks = ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { tasks: { id: string; title: string; source: string; parentTaskId: string | null }[] }).tasks;
      const c = tasks.find(t => t.title === 'Child job');
      child = c?.id ?? '';
      return c ? [c.source, c.parentTaskId] : null;
    }).toEqual(['task', parent]);
    const childRow = tree(page).locator(`[data-row="${child}"]`);
    await expect(childRow.locator('.tree-child-mark')).toHaveText('↳');
    await expect(childRow).toHaveAttribute('title', /from lead task/);
    const rows = await tree(page).locator('.tree-task').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.row));
    expect(rows.indexOf(child)).toBe(rows.indexOf(parent) + 1);

    await childRow.click();
    const origin = page.locator('section.pane-task .task-origin');
    await expect(origin).toContainText('Started by lead task');
    await origin.getByRole('button', { name: 'lead task' }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${parent}$`));
  });

  test('a task in Bypass asking for a Bypass task: the card says so in words; No refuses', async ({ page }) => {
    const threadId = await newThread(page, 'Bypass ask');
    const parent = await directTask(page, threadId, 'bypass lead');
    await taskState(page, parent, 'idle');
    expect((await page.request.post(`/api/tasks/${parent}/mode`, { data: { mode: 'bypass' }, headers: WEB })).ok()).toBe(true);
    const ask = { machine: 'pc', project: 'demo', mode: 'bypass', prompt: 'Delete the build folder' };
    expect((await page.request.post(`/api/tasks/${parent}/messages`, { data: { text: `mcp start_task ${JSON.stringify(ask)}` }, headers: WEB })).ok()).toBe(true);

    await page.goto(`/thread/${threadId}/${parent}`);
    const card = page.locator('section.pane-task').getByRole('region', { name: 'Start a new task?' });
    await expect(card.locator('.start-task-bypass')).toHaveText('Bypass: this task will run every command without asking you.');
    await card.getByRole('button', { name: 'No' }).click();
    await expect(page.locator('.card-closed').filter({ hasText: 'Start task: Delete the build folder' })).toContainText('Refused');
  });
});

test.describe('phone', () => {
  test.use(PHONE);

  test("the router's task list says which task started a task", async ({ page }) => {
    const threadId = await newThread(page, 'Phone parent');
    const parent = await directTask(page, threadId, 'phone lead');
    await taskState(page, parent, 'idle');
    const ask = { machine: 'pc', project: 'demo', title: 'Phone child', prompt: 'Say hi' };
    expect((await page.request.post(`/api/tasks/${parent}/messages`, { data: { text: `mcp start_task ${JSON.stringify(ask)}` }, headers: WEB })).ok()).toBe(true);
    await expect.poll(async () => ((await (await page.request.get('/api/approvals?state=pending')).json()) as { taskId: string; id: string }[])
      .filter(a => a.taskId === parent).length).toBe(1);
    const [a] = ((await (await page.request.get('/api/approvals?state=pending')).json()) as { taskId: string; id: string }[]).filter(x => x.taskId === parent);
    expect((await page.request.post(`/api/approvals/${a.id}`, { data: { decision: 'allow' }, headers: WEB })).ok()).toBe(true);

    await page.goto(`/thread/${threadId}/router`);
    const childRow = page.locator('.task-row').filter({ hasText: 'Phone child' });
    await expect(childRow.locator('.task-row-origin')).toHaveText('↳ from phone lead');
    await childRow.click();
    await expect(page.locator('.task-origin')).toContainText('Started by phone lead');
  });
});

test.describe('the app itself', () => {
  test.use(DESKTOP);

  // The config adds the client header to every request the browser makes (Playwright applies it to every context, and
  // it wins over a page's own), so the network cannot show whether the app sends it. A spy on window.fetch can: it
  // records the headers the app's own code passes.
  test('sends the client header itself when it makes a thread', async ({ page }) => {
    await page.addInitScript(() => {
      const calls: { url: string; method: string; client: string | null }[] = [];
      (window as unknown as { __calls: typeof calls }).__calls = calls;
      const real = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        calls.push({ url, method: init?.method ?? 'GET', client: new Headers(init?.headers).get('x-switchboard-client') });
        return real(input, init);
      };
    });
    await page.goto('/');
    await machinesOnline(page);
    await page.locator('.sidebar-head').getByRole('button', { name: 'New thread' }).click();
    await expect(page).toHaveURL(/\/thread\/[0-9a-f-]{36}\/router$/);
    const calls = await page.evaluate(() => (window as unknown as { __calls: { url: string; method: string; client: string | null }[] }).__calls);
    const creates = calls.filter(c => c.method === 'POST' && new URL(c.url, 'http://x').pathname === '/api/threads');
    expect(creates.length).toBeGreaterThan(0);
    expect(creates.map(c => c.client)).toEqual(creates.map(() => 'web'));
    // And every API call the app made on the way.
    expect(calls.filter(c => new URL(c.url, 'http://x').pathname.startsWith('/api/')).every(c => c.client === 'web')).toBe(true);
  });
});
