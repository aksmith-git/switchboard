import { expect, test } from '@playwright/test';
import { directTask, newThread, routerTasks, taskState, expandInTree } from './helpers.ts';

// The workspace's tabs (plan 6, D1-D4) and the frame's keys: history, closed tabs, Ctrl/Cmd+1-9, the old addresses,
// the tree's arrow keys and the status bar's bell.

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('switching tabs replaces the history entry, and Back goes to the tree', async ({ page }) => {
    const threadId = await newThread(page, 'History');
    const { 'task a': a, 'task b': b } = await routerTasks(page, threadId, [{ title: 'task a', prompt: 'one' }, { title: 'task b', prompt: 'two' }]);
    await page.goto('/');
    await page.getByRole('treeitem', { name: /History/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
    await page.getByRole('tab', { name: /task a/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${a}$`));
    await page.getByRole('tab', { name: /task b/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${b}$`));
    await page.getByRole('tab', { name: 'Router' }).click();
    await page.goBack();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(page.getByRole('tree', { name: 'Threads' })).toBeVisible();

    // The top bar's Back steps back to the tree rather than adding an entry.
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
    await page.getByRole('button', { name: 'Back to threads' }).click();
    await expect(page).toHaveURL(/:7795\/$/);
    await page.goBack();
    await expect(page).not.toHaveURL(/thread/);
  });

  test('the old addresses open, replaced by the new ones', async ({ page }) => {
    const threadId = await newThread(page, 'Old address');
    const taskId = await directTask(page, threadId, 'from a notification');
    await page.goto(`/threads/${threadId}`);
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
    await page.goto(`/tasks/${taskId}`);
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await expect(page.getByRole('tab', { name: /from a notification/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('the bell opens the Needs you sheet, and a row lands on the task\'s tab', async ({ page }) => {
    const threadId = await newThread(page, 'Bell');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo bell"}');
    await taskState(page, taskId, 'waiting');
    await page.goto('/');
    await page.locator('.statusbar').getByRole('button', { name: /need/ }).click();
    await expect(page).toHaveURL(/\/needs$/);
    const sheet = page.getByRole('dialog', { name: 'Needs you' });
    await expect(sheet).toContainText('echo bell');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page).toHaveURL(/:7795\/$/);
    await page.locator('.statusbar').getByRole('button', { name: /need/ }).click();
    await sheet.getByRole('button', { name: /echo bell/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await expect(page.locator('section.pane-task').getByRole('region', { name: 'Allow Bash to run this?' })).toBeVisible();
  });
});

test.describe('Duo open', () => {
  test.use({ viewport: { width: 951, height: 620 }, hasTouch: true, isMobile: true });

  test('the tree is a drawer: the menu button opens it with focus inside, Esc closes it, a row opens its thread', async ({ page }) => {
    const first = await newThread(page, 'Drawer one');
    await newThread(page, 'Drawer two');
    await page.goto(`/thread/${first}/router`);
    const drawer = page.locator('section.drawer');
    await expect(drawer).toHaveAttribute('aria-hidden', 'true');
    const button = page.getByRole('button', { name: 'Threads' });
    await button.click();
    await expect(drawer).toHaveClass(/open/);
    await expect(drawer.getByRole('treeitem', { name: /Drawer one/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).not.toHaveClass(/open/);
    await expect(button).toBeFocused();
    await button.click();
    await drawer.getByRole('treeitem', { name: /Drawer two/ }).click();
    await expect(page).toHaveURL(/\/thread\/[0-9a-f-]{36}\/router$/);
    await expect(page.locator('section.pane-router h1')).toHaveText('Drawer two');
    await expect(drawer).not.toHaveClass(/open/);
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a closed tab hides without stopping the task, stays closed after a reload, and comes back from the tree', async ({ page }) => {
    const threadId = await newThread(page, 'Closing');
    const { 'keep me': a, 'close me': b } = await routerTasks(page, threadId, [{ title: 'keep me', prompt: 'one' }, { title: 'close me', prompt: 'two' }]);
    await taskState(page, b, 'idle');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/${b}`);
    const group = page.locator('section.pane-task');
    await group.getByRole('button', { name: 'Task actions' }).click();
    await page.getByRole('menuitem', { name: 'Close tab' }).click();
    await expect(group.getByRole('tab', { name: /close me/ })).toHaveCount(0);
    // The next tab shows, and the task is still in the tree.
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${a}$`));
    const tree = page.getByRole('tree', { name: 'Threads' });
    await expect(tree.getByRole('treeitem', { name: /close me/ })).toBeVisible();

    await page.reload();
    await expect(group.getByRole('tab', { name: /keep me/ })).toBeVisible();
    await expect(group.getByRole('tab', { name: /close me/ })).toHaveCount(0);

    await tree.getByRole('treeitem', { name: /close me/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${b}$`));
    await expect(group.getByRole('tab', { name: /close me/ })).toHaveAttribute('aria-selected', 'true');
  });

  test('a middle click on the selected Router tab goes Home and deletes nothing; on a task tab it only hides it', async ({ page }) => {
    const threadId = await newThread(page, 'Middle click');
    const { 'mid task': a } = await routerTasks(page, threadId, [{ title: 'mid task', prompt: 'one' }]);
    await taskState(page, a, 'idle');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/router`);
    const router = page.getByRole('tab', { name: /^Router/ });
    await expect(router).toHaveAttribute('aria-selected', 'true');
    await router.click({ button: 'middle' });
    await expect(page).toHaveURL(/:7795\/$/);
    const tree = page.getByRole('tree', { name: 'Threads' });
    await expect(tree.getByRole('treeitem', { name: /Middle click/ })).toBeVisible();
    // The task tab: a middle click hides it, the task stays in the tree.
    await page.goto(`/thread/${threadId}/${a}`);
    await page.locator('section.pane-task').getByRole('tab', { name: /mid task/ }).click({ button: 'middle' });
    await expect(page.locator('section.pane-task').getByRole('tab', { name: /mid task/ })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: /mid task/ })).toBeVisible();
  });

  test('a closed tab shows again while its task needs the user', async ({ page }) => {
    const threadId = await newThread(page, 'Needs me');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo again"}');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const group = page.locator('section.pane-task');
    await group.getByRole('tab', { name: /echo again/ }).press('Delete');
    await taskState(page, taskId, 'waiting');
    await expect(group.getByRole('tab', { name: /echo again/ })).toBeVisible();
    // It opened again for good: answered, the task is idle and its tab stays, even with another tab active.
    const pending = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string; taskId: string }[];
    await page.request.post(`/api/approvals/${pending.find(a => a.taskId === taskId)!.id}`, { data: { decision: 'allow' } });
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/router`);
    await expect(group.getByRole('tab', { name: /echo again/ })).toBeVisible();
  });

  test('Ctrl+1-9 switch tabs; Ctrl+K opens the switcher', async ({ page }) => {
    const threadId = await newThread(page, 'Keys');
    await routerTasks(page, threadId, [{ title: 'first', prompt: 'one' }, { title: 'second', prompt: 'two' }]);
    await page.goto(`/thread/${threadId}/router`);
    const tabs = page.locator('section.pane-task').getByRole('tab');
    await expect(tabs).toHaveCount(2);
    // Tabs are in creation order; Ctrl+2 is the first task tab.
    const [a, b] = await tabs.evaluateAll(els => els.map(el => (el as HTMLElement).dataset.tab!));
    await page.keyboard.press('Control+3');
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${b}$`));
    await page.keyboard.press('Control+2');
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${a}$`));
    await page.keyboard.press('Control+1');
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });

  test('a mouse wheel scrolls a full tab strip sideways, with no scroll bar', async ({ page }) => {
    const threadId = await newThread(page, 'Wheel');
    await routerTasks(page, threadId, Array.from({ length: 5 }, (_, i) => ({ title: `a long task title that will not fit, number ${i + 1}`, prompt: 'one' })));
    await page.goto(`/thread/${threadId}/router`);
    const strip = page.locator('section.pane-task').getByRole('tablist');
    await expect(strip.getByRole('tab')).toHaveCount(5);
    const box = await strip.evaluate((el: HTMLElement) => ({ max: el.scrollWidth - el.clientWidth, bar: el.offsetHeight - el.clientHeight }));
    expect(box.max).toBeGreaterThan(300);
    expect(box.bar).toBe(0);
    // Scrolled all the way left first (the newest task's tab is active), then the wheel takes it right.
    await strip.hover();
    await page.mouse.wheel(0, -10000);
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBe(0);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBe(300);
    await page.mouse.wheel(0, 10000);
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBe(box.max);
  });

  test('clicking a collapsed thread opens it but leaves it collapsed until its chevron is used', async ({ page }) => {
    const threadId = await newThread(page, 'Stay collapsed');
    const taskId = await directTask(page, threadId, 'hidden child');
    await taskState(page, taskId, 'idle');
    await page.goto('/');
    const tree = page.getByRole('tree', { name: 'Threads' });
    const row = tree.getByRole('treeitem', { name: /Stay collapsed/ });
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(tree.getByRole('treeitem', { name: /hidden child/ })).toHaveCount(0);
    // Opening a task from elsewhere and coming back does not expand it either; only the chevron does.
    await row.locator('.tree-twisty').click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(tree.getByRole('treeitem', { name: /hidden child/ })).toBeVisible();
  });

  test('the tree has tree roles and arrow keys', async ({ page }) => {
    const threadId = await newThread(page, 'Arrow keys');
    await directTask(page, threadId, 'child row');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/router`);
    const tree = page.getByRole('tree', { name: 'Threads' });
    const row = tree.getByRole('treeitem', { name: /Arrow keys/ });
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await row.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowRight');
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowRight');
    const child = tree.getByRole('treeitem', { name: /child row/ });
    await expect(child).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/[0-9a-f-]{36}$`));
    await expect(page.locator('section.pane-task .breadcrumb')).toContainText('child row');
  });

  test('the bell opens the NEEDS YOU view in the sidebar', async ({ page }) => {
    await page.goto('/');
    const view = page.locator('[data-view="needs"]');
    const head = view.getByRole('button', { name: /Needs you/ });
    if ((await head.getAttribute('aria-expanded')) === 'true') await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await page.locator('.statusbar').getByRole('button', { name: /need/ }).click();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(page).toHaveURL(/:7795\/$/);
  });
});
