import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Recent changes (issue #21, the list alone): Settings → Updates lists what changed lately in the build. The list is
// compiled into the app from the commit history of the folder it was built in (vite.config.ts), so what it holds
// depends on that checkout: a full clone has many changes, a shallow one (CI checks out a single commit) may have one
// or none. These tests check whichever the build has; packages/web/test/changes.test.ts covers how the list is made.

const SIZES = [
  { name: 'phone', width: 375, height: 812, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
] as const;

/** How many show before "Show all" (RecentChanges.tsx FIRST). */
const FIRST = 8;

async function noSeriousViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('[data-recent-changes]').analyze();
  expect(violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id)).toEqual([]);
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test('Settings → Updates lists the recent changes, a dated line each, and can show them all', async ({ page }) => {
      await page.goto('/settings');
      const updates = page.locator('.page-settings [data-view="settings-updates"]');
      const block = updates.locator('[data-recent-changes]');
      await expect(block.getByRole('heading', { name: 'Recent changes' })).toBeVisible();
      // Under the switch, in the same section.
      await expect(updates.getByRole('switch', { name: 'Check for updates' })).toBeVisible();

      const rows = block.locator('.recent-changes-list li');
      const total = await rows.count();
      if (total === 0) {
        await expect(block.locator('[data-recent-empty]')).toHaveText('This build of Switchboard has no list of changes.');
        await expect(block.getByRole('button')).toHaveCount(0);
      } else {
        await expect(block.locator('[data-recent-empty]')).toHaveCount(0);
        expect(total).toBeLessThanOrEqual(FIRST);
        // Each row: a day ("17 Dec", with a year when it is an earlier one) and what changed.
        await expect(rows.first().locator('time')).toHaveText(/^\d{1,2} \w{3,4}( \d{4})?$/);
        await expect(rows.first().locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
        expect(((await rows.first().locator('span').textContent()) ?? '').trim().length).toBeGreaterThan(0);

        const more = block.getByRole('button', { name: /^Show all \d+$/ });
        if (total < FIRST) {
          await expect(more).toHaveCount(0);
        } else if (await more.count()) {
          const all = Number(/\d+/.exec((await more.textContent()) ?? '')![0]);
          expect(all).toBeGreaterThan(FIRST);
          await more.click();
          await expect(rows).toHaveCount(all);
          await block.getByRole('button', { name: 'Show fewer' }).click();
          await expect(rows).toHaveCount(FIRST);
        }
      }

      // Nothing scrolls sideways, and the block has no serious accessibility problem.
      expect(await page.locator('.page').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await noSeriousViolations(page);
    });
  });
}
