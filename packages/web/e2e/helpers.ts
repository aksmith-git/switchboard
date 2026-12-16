import { expect, type Locator, type Page } from '@playwright/test';

// Shared by the e2e tests: the fake Claude runs "tool Bash {...}" after asking for permission and replies "done";
// "hold <file>" keeps a turn running until the file exists; anything else is echoed.

export const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export async function machinesOnline(page: Page): Promise<void> {
  await expect(page.locator('.statusbar .sb-machine[data-state="online"]')).toHaveCount(2);
}

/** The header the app sends on every API call (CLIENT_HEADER): with it, what a test makes is the user's, not a script's. */
export const WEB = { 'x-switchboard-client': 'web' };

export async function newThread(page: Page, title: string): Promise<string> {
  const res = await page.request.post('/api/threads', { data: { title }, headers: WEB });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** A task started straight on the pc (`@pc <text>`), as the user would from the composer. Its title is the text. */
export async function directTask(page: Page, threadId: string, text: string): Promise<string> {
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text: `@pc ${text}` }, headers: WEB });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { task: { id: string } }).task.id;
}

/**
 * Several tasks in one thread, started by the router (the fake router runs each `mcp start_task {...}` line), on the
 * pc in "demo", in this order. A second `@pc` message would go to the thread's current pc task instead. Returns the
 * ids by title, once the thread has them all.
 */
export async function routerTasks(page: Page, threadId: string, tasks: { title: string; prompt: string }[]): Promise<Record<string, string>> {
  const lines = tasks.map(t => `mcp start_task ${JSON.stringify({ machine: 'pc', project: 'demo', prompt: t.prompt, title: t.title })}`);
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text: lines.join('\n') }, headers: WEB });
  expect(res.ok()).toBe(true);
  let found: { id: string; title: string }[] = [];
  await expect.poll(async () => {
    found = ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { tasks: { id: string; title: string }[] }).tasks;
    return found.length;
  }).toBe(tasks.length);
  return Object.fromEntries(found.map(t => [t.title, t.id]));
}

/** Waits for a task to reach a state, through the API. */
export async function taskState(page: Page, taskId: string, state: string): Promise<void> {
  await expect.poll(async () => ((await (await page.request.get(`/api/tasks/${taskId}`)).json()) as { state: string }).state).toBe(state);
}

/** Opening a thread no longer expands it in the tree: expand it the way the user would have, before the page loads. */
export async function expandInTree(page: Page, ...threadIds: string[]): Promise<void> {
  await page.addInitScript(ids => {
    const key = 'switchboard.treeExpanded';
    let have: Record<string, boolean> = {};
    try { have = JSON.parse(localStorage.getItem(key) ?? '{}'); } catch { have = {}; }
    for (const id of ids) have[id] = true;
    localStorage.setItem(key, JSON.stringify(have));
  }, threadIds);
}

/** Whether a scrolling list overflows, and whether its visible height ends at an option's bottom (no row cut off). */
export async function wholeRows(list: Locator): Promise<{ overflows: boolean; whole: boolean }> {
  return list.evaluate(el => {
    const box = el.getBoundingClientRect();
    const top = box.top + el.clientTop - el.scrollTop;
    const bottoms = [...el.querySelectorAll('[role="option"]')].map(r => r.getBoundingClientRect().bottom - top);
    return { overflows: el.scrollHeight > el.clientHeight + 1, whole: bottoms.some(b => Math.abs(b - el.clientHeight) < 1) };
  });
}
