import { expect, test } from '@playwright/test';
import { machinesOnline, UUID } from './helpers.ts';

// The smoke test at every device size (spec section 11, item 5): start a thread, send a message, see the task card,
// approve, open the task's tab and see the result. The fake Claude asks to run Bash for "tool Bash {...}" and replies
// "done" once it is allowed. Touch sizes run with a coarse pointer, as on the devices.

const SIZES = [
  { name: 'iPhone mini', width: 375, height: 812, layout: 'compact', short: false, touch: true },
  { name: 'Duo closed', width: 382, height: 618, layout: 'compact', short: false, touch: true },
  { name: 'Duo closed, landscape', width: 594, height: 406, layout: 'compact', short: true, touch: true },
  { name: 'Duo open, portrait', width: 669, height: 902, layout: 'medium', short: false, touch: true },
  { name: 'Duo open, landscape', width: 951, height: 620, layout: 'wide', short: false, touch: true },
  { name: 'iPad portrait', width: 820, height: 1180, layout: 'medium', short: false, touch: true },
  { name: 'iPad landscape', width: 1180, height: 820, layout: 'wide', short: false, touch: true },
  { name: 'desktop', width: 1440, height: 900, layout: 'desktop', short: false, touch: false },
];

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test(`${size.width}x${size.height}: send, see the task card, approve, open its tab, see the result`, async ({ page }) => {
      await page.goto('/');
      const shell = page.locator('.shell');
      await expect(shell).toHaveAttribute('data-layout', size.layout);
      await expect(shell).toHaveAttribute('data-short', String(size.short));
      await machinesOnline(page);

      // The top bar's or the sidebar's + (Home on Wide and Desktop has a New thread button too).
      await page.locator('section.pane-side:not(.drawer)').getByRole('button', { name: 'New thread' }).click();
      await expect(page).toHaveURL(new RegExp(`/thread/${UUID}/router$`));
      const threadUrl = page.url();
      const router = page.locator('section.pane-router');
      await router.getByRole('textbox', { name: 'Message' }).fill('@pc tool Bash {"command":"echo smoke"}');
      // The chips reflect the typed prefix.
      await expect(router.getByRole('button', { name: '@pc' })).toHaveAttribute('aria-pressed', 'true');
      await router.getByRole('button', { name: 'Send' }).click();

      // The task in the router's task list; its approval is in the task's tab, not in the router's.
      const row = router.locator('.task-list').getByRole('button', { name: /tool Bash/ });
      await expect(row).toContainText('pc · demo');
      await expect(row.getByRole('img', { name: 'Needs you' })).toBeVisible();
      await expect(router.getByRole('region', { name: /^Allow/ })).toHaveCount(0);

      // The task's tab: in the one tab strip on Compact and Medium, in the task group on Wide and Desktop.
      const tab = page.getByRole('tab', { name: /tool Bash/ });
      await expect(tab).toBeVisible();
      await row.click();
      await expect(page).toHaveURL(new RegExp(`/thread/${UUID}/${UUID}$`));
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const task = page.locator('section.pane-task');
      const approval = task.getByRole('region', { name: 'Allow Bash to run this?' });
      await expect(approval).toContainText('echo smoke');
      await approval.getByRole('button', { name: 'Yes' }).click();
      await expect(task.locator('.breadcrumb')).toContainText('Done');
      await expect(task.locator('.breadcrumb')).toContainText('pc');
      await expect(task.locator('.msg-assistant')).toContainText('done');
      await expect(task.locator('.turn-line')).toContainText('Turn done');
      await expect(task.getByRole('button', { name: /Bash/ })).toBeVisible();
      // Compact and Medium show one tab at a time; Wide and Desktop keep the Router beside the task.
      const split = size.layout === 'wide' || size.layout === 'desktop';
      await expect(router).toHaveCount(split ? 1 : 0);

      // Switching tabs replaced the history entry, so Back goes straight to the tree (D1).
      expect(page.url()).not.toBe(threadUrl);
      await page.goBack();
      await expect(page).toHaveURL(/:7795\/$/);
    });
  });
}
