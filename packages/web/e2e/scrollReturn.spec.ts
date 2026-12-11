import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread } from './helpers.ts';

// Returning to a thread (or its task) lands at the very bottom, unless you had scrolled up there.

const LONG = Array.from({ length: 14 }, (_, i) => `point ${i + 1} of a long request that goes on and on and on`).join('\n');

async function ask(page: Page, id: string, text: string): Promise<void> {
  expect((await page.request.post(`/api/threads/${id}/messages`, { data: { text } })).ok()).toBe(true);
}
const gap = (page: Page, sel: string) => page.locator(sel).locator('.pane-body').evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));

for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 375, height: 667 }, true]] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('router and task panes are exactly at the bottom after switching away and back', async ({ page }) => {
      const a = await newThread(page, 'Scroll A');
      const b = await newThread(page, 'Scroll B');
      for (let i = 0; i < 4; i++) await ask(page, a, LONG);
      await ask(page, b, 'short');
      const task = await directTask(page, a, LONG);
      await page.goto(`/thread/${a}/router`);
      await machinesOnline(page);
      await expect(page.locator('.msg-router').last()).toBeVisible();
      await expect.poll(() => gap(page, 'section.pane-router')).toBe(0);
      await page.goto(`/thread/${a}/${task}`);
      await expect.poll(() => gap(page, 'section.pane-task')).toBe(0);
      // Switching tabs inside the app keeps the pane's anchor; returning must land at the very end.
      for (let round = 0; round < 3; round++) {
        await page.getByRole('tab', { name: 'Router' }).click();
        await page.waitForTimeout(800);
        expect(await gap(page, 'section.pane-router'), `router round ${round}`).toBe(0);
        await page.getByRole('tab', { name: /point 1 of/ }).click();
        await page.waitForTimeout(800);
        expect(await gap(page, 'section.pane-task'), `task round ${round}`).toBe(0);
      }
    });
  });
}
