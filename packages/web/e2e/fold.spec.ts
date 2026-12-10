import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, newThread, routerTasks } from './helpers.ts';

// Folding the Duo (spec section 11, item 5; plan 6 D3 and D5): the open Duo in landscape (951 x 620) is Wide, the
// closed Duo (382 x 618) is Compact. The touch pointer is on, as on the device.

test.use({ hasTouch: true, isMobile: true });

/** A task with a long conversation, made through the API. */
async function longTask(page: Page): Promise<{ threadId: string; taskId: string }> {
  const threadId = await newThread(page, 'Fold check');
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long message that wraps on a narrow screen`).join('\n');
  return { threadId, taskId: await directTask(page, threadId, lines) };
}

/** The message at the top of the task pane and how far its top is from the pane's top. */
async function topMessage(body: Locator): Promise<{ key: string; offset: number }> {
  return body.evaluate(el => {
    const items = Array.from(el.querySelectorAll<HTMLElement>('[data-key]'));
    const first = items.find(i => i.offsetTop + i.offsetHeight > el.scrollTop)!;
    return { key: first.dataset.key!, offset: Math.round(first.offsetTop - el.scrollTop) };
  });
}

test('folding and unfolding keeps the task, the draft, the focus and the place', async ({ page }) => {
  await page.setViewportSize({ width: 951, height: 620 });
  const { threadId, taskId } = await longTask(page);
  // The address a notification opens becomes the task's tab in its thread.
  await page.goto(`/tasks/${taskId}`);
  await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
  const shell = page.locator('.shell');
  await expect(shell).toHaveAttribute('data-layout', 'wide');
  const task = page.locator('section.pane-task');
  await expect(task.locator('.turn-line')).toBeVisible();

  // Scroll to the middle of the long reply.
  const body = task.locator('.pane-body');
  await body.evaluate(el => { el.scrollTop = el.scrollHeight / 2; el.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(100);
  const before = await topMessage(body);

  const box = task.getByRole('textbox', { name: 'Message to this task' });
  await box.click();
  await box.pressSequentially('half a tho');

  for (const [width, height, layout] of [[382, 618, 'compact'], [951, 620, 'wide']] as const) {
    await page.setViewportSize({ width, height });
    await expect(shell).toHaveAttribute('data-layout', layout);
    await expect(task).toBeVisible();
    await expect(box).toHaveValue('half a tho');
    await expect(box).toBeFocused();
    await page.waitForTimeout(100);
    const now = await topMessage(body);
    expect(now.key).toBe(before.key);
    expect(Math.abs(now.offset - before.offset)).toBeLessThanOrEqual(2);
  }
});

test('Wide shows no element across the fold, and the right group has no Router tab', async ({ page }) => {
  await page.setViewportSize({ width: 951, height: 620 });
  const threadId = await newThread(page, 'Fold line');
  await directTask(page, threadId, 'hello');
  await page.goto(`/thread/${threadId}/router`);
  await expect(page.locator('section.pane-task .breadcrumb')).toBeVisible();
  const crossing = await page.evaluate(() => {
    const centre = window.innerWidth / 2;
    return Array.from(document.querySelectorAll<HTMLElement>('.shell > section:not(.drawer) *'))
      .filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left < centre - 1 && r.right > centre + 1; })
      .map(el => el.className || el.tagName);
  });
  expect(crossing).toEqual([]);
  await expect(page.locator('section.pane-router').getByRole('tab')).toHaveCount(0);
  await expect(page.locator('section.pane-task').getByRole('tab', { name: 'Router' })).toHaveCount(0);
});

test('on the Wide to Compact switch, the task in the right group becomes the active tab (D3)', async ({ page }) => {
  await page.setViewportSize({ width: 951, height: 620 });
  const threadId = await newThread(page, 'Right group');
  const ids = await routerTasks(page, threadId, [{ title: 'Alpha task', prompt: 'hello one' }, { title: 'Beta task', prompt: 'hello two' }]);
  await page.goto(`/thread/${threadId}/router`);
  const group = page.locator('section.pane-task');
  // No task picked: the right group shows one (the latest), and the route stays on the router.
  const selected = group.getByRole('tab', { selected: true });
  await expect(selected).toHaveCount(1);
  const other = (await selected.textContent())!.includes('Alpha') ? 'Beta task' : 'Alpha task';
  // Picking the other tab there sets the route, replacing the entry.
  await group.getByRole('tab', { name: new RegExp(other) }).click();
  await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${ids[other]}$`));
  await expect(group.locator('.breadcrumb')).toContainText(other);

  await page.setViewportSize({ width: 382, height: 618 });
  await expect(page.locator('.shell')).toHaveAttribute('data-layout', 'compact');
  await expect(page.getByRole('tab', { name: new RegExp(other) })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('section.pane-task .breadcrumb')).toContainText(other);
  await expect(page.locator('section.pane-router')).toHaveCount(0);

  // Back on Wide with the Router tab picked, the right group remembers the task it showed.
  await page.getByRole('tab', { name: 'Router' }).click();
  await page.setViewportSize({ width: 951, height: 620 });
  await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/router$`));
  await expect(page.locator('section.pane-task').getByRole('tab', { name: new RegExp(other) })).toHaveAttribute('aria-selected', 'true');
});
