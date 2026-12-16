import { expect, test, type Page } from '@playwright/test';
import { machinesOnline, newThread, taskState } from './helpers.ts';

// Back to work from a page (route.ts workExit, App toWork/pageBack): leaving Usage, Settings or Import chats returns
// to the thread's tabs that were open, with the same pane worked in. Home keeps its own button.

/** A thread with a pc task whose turn is done (so a usage reading exists). */
async function threadWithTask(page: Page, title: string): Promise<{ threadId: string; taskId: string }> {
  const threadId = await newThread(page, title);
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text: '@pc back to work' } });
  expect(res.ok()).toBe(true);
  const taskId = ((await res.json()) as { task: { id: string } }).task.id;
  await taskState(page, taskId, 'idle');
  return { threadId, taskId };
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Threads in the rail returns from Usage, Import chats and Settings to the open tabs and pane; Home stays Home', async ({ page }) => {
    const { threadId, taskId } = await threadWithTask(page, `Back to work ${Date.now()}`);
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const rail = page.getByRole('navigation', { name: 'Views' });
    for (const [pane, view] of [['router', 'Usage'], ['task', 'Import chats'], ['router', 'Settings']] as const) {
      await page.locator(`section.pane-${pane} .composer-input`).click();
      await rail.getByRole('button', { name: view, exact: true }).click();
      await expect(page).not.toHaveURL(/\/thread\//);
      await rail.getByRole('button', { name: 'Threads', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
      await expect(page.locator(`section.pane-${pane} .composer-input`)).toBeFocused();
      await expect(page.locator('section.pane-task')).toBeVisible();
    }
    // Usage, then Settings, then Threads: still back to the thread.
    await rail.getByRole('button', { name: 'Usage', exact: true }).click();
    await rail.getByRole('button', { name: 'Settings', exact: true }).click();
    await rail.getByRole('button', { name: 'Threads', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await rail.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('Back from Usage opened in a task returns to the task, not the tree', async ({ page }) => {
    const { threadId, taskId } = await threadWithTask(page, `Back to work phone ${Date.now()}`);
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    await page.locator('.statusbar .sb-usage').tap();
    await expect(page).toHaveURL(/\/usage$/);
    await page.locator('section.pane-page').getByRole('button', { name: 'Back' }).tap();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    // Opened from the tree, Back still returns to the tree.
    await page.goto('/');
    await page.getByRole('button', { name: /^Usage/ }).first().tap();
    await expect(page).toHaveURL(/\/usage$/);
    await page.locator('section.pane-page').getByRole('button', { name: 'Back' }).tap();
    await expect(page).toHaveURL(/\/$/);
  });
});
