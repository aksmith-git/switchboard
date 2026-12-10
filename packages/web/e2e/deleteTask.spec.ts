import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { directTask, machinesOnline, newThread, routerTasks, taskState, expandInTree } from './helpers.ts';

// Deleting one task from a thread (its ⋯ menu → Delete task…): it asks first, the tab goes and the next one shows, the
// tree drops the task, and the router tab keeps its row struck out. A running task is asked about as "Stop and delete".

const status = async (page: import('@playwright/test').Page, id: string) => (await page.request.get(`/api/tasks/${id}`)).status();

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('deletes a task after asking: its tab, tree row and data go, the next tab shows, the router tab keeps a struck-out row', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Delete a task');
    const { 'keep me': keep, 'delete me': gone } = await routerTasks(page, threadId, [{ title: 'keep me', prompt: 'one' }, { title: 'delete me', prompt: 'two' }]);
    await taskState(page, gone, 'idle');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/${gone}`);
    const group = page.locator('section.pane-task');
    await expect(group.getByRole('tab', { name: /delete me/ })).toHaveAttribute('aria-selected', 'true');

    await group.getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menu', { name: 'Task actions' }).getByRole('menuitem', { name: 'Delete task…' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete this task?' });
    await expect(confirm).toContainText('“delete me” and its tab and transcript leave this thread');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(group.getByRole('tab', { name: /delete me/ })).toBeVisible();

    await group.getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menu', { name: 'Task actions' }).getByRole('menuitem', { name: 'Delete task…' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(group.getByRole('tab', { name: /delete me/ })).toHaveCount(0);
    // The tab to its left shows (it was the last one).
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${keep}$`));
    const tree = page.getByRole('tree', { name: 'Threads' });
    await expect(tree.getByRole('treeitem', { name: /delete me/ })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: /keep me/ })).toBeVisible();
    await expect.poll(() => status(page, gone)).toBe(404);
    expect(await status(page, keep)).toBe(200);

    const router = page.locator('section.pane-router');
    await expect(router.locator('.task-row-deleted')).toContainText('delete me');
    await expect(router.locator('.task-list').getByRole('button', { name: /delete me/ })).toHaveCount(0);
    await expect(router).toContainText('Deleted the task “delete me”');

    await page.reload();
    await expect(group.getByRole('tab', { name: /keep me/ })).toBeVisible();
    await expect(group.getByRole('tab', { name: /delete me/ })).toHaveCount(0);
    await expect(router.locator('.task-row-deleted')).toContainText('delete me');
  });

  test('a task deleted on another device leaves this one too, moving to the next tab', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Deleted elsewhere');
    const { first, second } = await routerTasks(page, threadId, [{ title: 'first', prompt: 'one' }, { title: 'second', prompt: 'two' }]);
    await taskState(page, first, 'idle');
    await page.goto(`/thread/${threadId}/${first}`);
    const group = page.locator('section.pane-task');
    await expect(group.getByRole('tab', { name: /first/ })).toHaveAttribute('aria-selected', 'true');
    expect((await page.request.delete(`/api/tasks/${first}`)).status()).toBe(204);
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${second}$`));
    await expect(group.getByRole('tab', { name: /first/ })).toHaveCount(0);
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a running task is asked about as Stop and delete, and the Router tab shows after', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Delete running');
    const release = join(mkdtempSync(join(tmpdir(), 'sb-delete-')), 'release');
    try {
      const taskId = await directTask(page, threadId, `hold ${release}`);
      await taskState(page, taskId, 'working');
      await page.goto(`/thread/${threadId}/${taskId}`);
      await page.getByRole('button', { name: 'Thread actions' }).tap();
      await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Delete task…' }).tap();
      const confirm = page.getByRole('alertdialog', { name: 'Stop and delete this task?' });
      await expect(confirm).toContainText('is still running on the pc');
      await confirm.getByRole('button', { name: 'Stop and delete' }).tap();
      await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
      await expect.poll(() => status(page, taskId)).toBe(404);
      await expect(page.getByRole('tab', { name: /hold/ })).toHaveCount(0);
    } finally {
      writeFileSync(release, 'go');
    }
  });
});
