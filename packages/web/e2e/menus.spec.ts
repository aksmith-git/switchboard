import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 7, P8: a task's ⋯ menu. Model ▸, Effort ▸ ("Applies at next start"), Mode ▸, Stop, Resume, Fork into a new
// task, Rename task, Copy session id, Copy transcript as markdown, Open folder in VS Code (only from a browser on
// the same OS as the task's machine, when its folder is known), Close tab and Delete task… (deleteTask.spec.ts).

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const task = async (page: Page, id: string) => (await (await page.request.get(`/api/tasks/${id}`)).json()) as Record<string, unknown>;

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Task actions' }).click();
  const menu = page.getByRole('menu', { name: 'Task actions' });
  await expect(menu).toBeVisible();
  return menu;
}

/** A finished task on the pc, open in its tab. */
async function finishedTask(page: Page, title: string): Promise<{ threadId: string; taskId: string }> {
  await page.goto('/');
  await machinesOnline(page);
  const threadId = await newThread(page, `Menu ${title}`);
  const taskId = await directTask(page, threadId, title);
  await taskState(page, taskId, 'idle');
  await page.goto(`/thread/${threadId}/${taskId}`);
  await expect(page.locator('section.pane-task')).toContainText(`echo: ${title}`);
  return { threadId, taskId };
}

test.describe('desktop, on a Mac', () => {
  test.use({ viewport: { width: 1440, height: 900 }, userAgent: MAC_UA });

  test('Model, Effort and Mode open as submenus with the current choice; Bypass asks first', async ({ page }) => {
    const { taskId } = await finishedTask(page, 'submenus');
    let menu = await openMenu(page);
    for (const name of ['Rename task…', 'Copy session id', 'Copy transcript as markdown', 'Fork into a new task', 'Close tab']) {
      await expect(menu.getByRole('menuitem', { name })).toBeVisible();
    }
    // A Mac never opens a folder on a machine with another OS (the test runners report this host's OS).
    if (process.platform !== 'darwin') await expect(menu.getByRole('menuitem', { name: 'Open folder in VS Code' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Stop task' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: /^Model/ })).toContainText('Default');

    await menu.getByRole('menuitem', { name: /^Model/ }).click();
    const model = page.getByRole('menu', { name: 'Model' });
    await expect(model.getByRole('menuitemradio')).toHaveText(['Default', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
    await expect(model.getByRole('menuitemradio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true');
    await model.getByRole('menuitem', { name: 'Model' }).click();

    await menu.getByRole('menuitem', { name: /^Effort/ }).click();
    const effort = page.getByRole('menu', { name: 'Effort' });
    await expect(effort).toContainText('Applies at next start');
    await expect(effort.getByRole('menuitemradio')).toHaveText(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max']);
    await page.keyboard.press('Escape');
    await expect(menu.getByRole('menuitem', { name: /^Effort/ })).toBeVisible();

    await menu.getByRole('menuitem', { name: /^Mode\b/ }).click();
    const mode = page.getByRole('menu', { name: 'Mode' });
    await expect(mode.getByRole('menuitemradio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true');
    await mode.getByRole('menuitemradio', { name: 'Bypass…' }).click();
    await page.getByRole('alertdialog', { name: 'Switch to Bypass?' }).getByRole('button', { name: 'Switch to Bypass' }).click();
    await expect.poll(async () => (await task(page, taskId)).mode).toBe('bypass');
    menu = await openMenu(page);
    await expect(menu.getByRole('menuitem', { name: /^Mode\b/ })).toContainText('Bypass');
  });

  test('copies the session id and the transcript as markdown', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const { taskId } = await finishedTask(page, 'copy me');
    const sessionId = (await task(page, taskId)).sessionId as string;
    expect(sessionId).toBeTruthy();

    await (await openMenu(page)).getByRole('menuitem', { name: 'Copy session id' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Session id copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(sessionId);

    await (await openMenu(page)).getByRole('menuitem', { name: 'Copy transcript as markdown' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Transcript copied' })).toBeVisible();
    // The Windows clipboard gives the line ends back as CRLF.
    const md = (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
    expect(md).toMatch(/^# copy me\n\npc · demo/);
    expect(md).toContain('## You\n\ncopy me');
    expect(md).toContain('## Claude\n\necho: copy me');
  });

  test('Stop stops a running task, and Resume starts it again', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Menu stop');
    const release = join(mkdtempSync(join(tmpdir(), 'sb-menu-')), 'release');
    const taskId = await directTask(page, threadId, `hold ${release}`);
    try {
      await taskState(page, taskId, 'working');
      await page.goto(`/thread/${threadId}/${taskId}`);
      let menu = await openMenu(page);
      await expect(menu.getByRole('menuitem', { name: 'Resume' })).toHaveCount(0);
      await menu.getByRole('menuitem', { name: 'Stop task' }).click();
      await taskState(page, taskId, 'stopped');
      menu = await openMenu(page);
      await expect(menu.getByRole('menuitem', { name: 'Stop task' })).toHaveCount(0);
      await menu.getByRole('menuitem', { name: 'Resume' }).click();
      await expect.poll(async () => (await task(page, taskId)).state).not.toBe('stopped');
    } finally {
      writeFileSync(release, 'go');
    }
  });

  test('Fork into a new task opens the fork as a tab in the same thread', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Menu fork');
    // A task resumed in place on a session the e2e server seeds, so its session id has a file the fork can read (the
    // fake Claude writes none of its own).
    const res = await page.request.post('/api/sessions/0b9c3f8e-6a1d-4c2b-9e7f-1a2b3c4d5e01/continue',
      { data: { machine: 'pc', project: 'demo', fork: false, threadId, prompt: 'carry on' } });
    expect(res.ok()).toBe(true);
    const source = ((await res.json()) as { id: string }).id;
    await taskState(page, source, 'idle');
    await page.goto(`/thread/${threadId}/${source}`);
    await (await openMenu(page)).getByRole('menuitem', { name: 'Fork into a new task' }).click();
    await expect(page.locator('section.pane-task').getByRole('tab')).toHaveCount(2);
    await expect(page).not.toHaveURL(new RegExp(`/${source}$`));
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/[0-9a-f-]{36}$`));
    const tasks = ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { tasks: unknown[] }).tasks;
    expect(tasks).toHaveLength(2);
  });

  test('sets the model now and the effort for the next start', async ({ page }) => {
    const { taskId } = await finishedTask(page, 'model and effort');
    await (await openMenu(page)).getByRole('menuitem', { name: /^Model/ }).click();
    await page.getByRole('menu', { name: 'Model' }).getByRole('menuitemradio', { name: 'Sonnet' }).click();
    await expect.poll(async () => (await task(page, taskId)).model).toBe('sonnet');
    await expect((await openMenu(page)).getByRole('menuitem', { name: /^Model/ })).toContainText('Sonnet');
    await page.keyboard.press('Escape');

    await (await openMenu(page)).getByRole('menuitem', { name: /^Effort/ }).click();
    await page.getByRole('menu', { name: 'Effort' }).getByRole('menuitemradio', { name: 'High', exact: true }).click();
    await expect.poll(async () => (await task(page, taskId)).effort).toBe('high');
    await (await openMenu(page)).getByRole('menuitem', { name: /^Effort/ }).click();
    await expect(page.getByRole('menu', { name: 'Effort' }).getByRole('menuitemradio', { name: 'High', exact: true })).toHaveAttribute('aria-checked', 'true');
  });

  test('renames a task', async ({ page }) => {
    const { taskId } = await finishedTask(page, 'old task name');
    await (await openMenu(page)).getByRole('menuitem', { name: 'Rename task…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename task' });
    await dialog.getByRole('textbox', { name: 'Task title' }).fill('New task name');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('section.pane-task').getByRole('tab', { name: /New task name/ })).toBeVisible();
    await expect(page.locator('.crumb-title')).toHaveText('New task name');
    await expect.poll(async () => (await task(page, taskId)).title).toBe('New task name');
  });
});

// The test runners report this host's OS (process.platform), so this browser says it runs on the same one.
const HOST_UA = process.platform === 'darwin' ? MAC_UA : process.platform === 'win32' ? WINDOWS_UA : null;

test.describe('desktop, on the same OS as the machine', () => {
  test.use({ viewport: { width: 1440, height: 900 }, userAgent: HOST_UA ?? WINDOWS_UA });

  test("offers Open folder in VS Code for a pc task once the pc reports the project's folder", async ({ page }) => {
    test.skip(!HOST_UA, 'Open folder is only offered on Windows and macOS');
    await finishedTask(page, 'vscode');
    await expect((await openMenu(page)).getByRole('menuitem', { name: 'Open folder in VS Code' })).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test("the workspace's ⋯ menu has the thread's actions, then the task's", async ({ page }) => {
    await finishedTask(page, 'phone menu');
    await page.getByRole('button', { name: 'Thread actions' }).click();
    const menu = page.getByRole('menu', { name: 'Thread actions' });
    await expect(menu.getByRole('menuitem', { name: 'Rename…' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /^Model/ })).toHaveClass(/menu-group/);
    await expect(menu.getByRole('menuitem', { name: 'Close tab' })).toBeVisible();
    await menu.getByRole('menuitem', { name: /^Effort/ }).tap();
    await expect(page.getByRole('menu', { name: 'Effort' })).toContainText('Applies at next start');
  });
});
