import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { MachineStatus } from '@switchboard/protocol';
import { machinesOnline } from './helpers.ts';

// A machine's help (issue #7, stage 1): the e2e server's machines are both online, so the pc is shown offline by
// answering GET /api/machines for it. Check again reads the real list once the route is gone.

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;

async function pcOffline(page: Page): Promise<void> {
  const real = (await (await page.request.get('/api/machines')).json()) as MachineStatus[];
  const machines = real.map(m => (m.name === 'pc'
    ? { ...m, state: 'offline', detail: null, stats: null, os: 'linux', lastSeen: new Date(Date.now() - 20 * 60_000).toISOString() }
    : m));
  await page.route('**/api/machines', route => route.fulfill({ json: machines }));
}

async function noSeriousViolations(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include('.machine-help').analyze();
  expect(violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id)).toEqual([]);
}

test.describe('machine help', () => {
  // page.route does not see requests the service worker answers.
  test.use({ serviceWorkers: 'block' });

  test.describe('on a desktop', () => {
    test.use(DESKTOP);

    test('the status bar opens it for an offline machine; Check again clears it once the machine is back', async ({ page }) => {
      await pcOffline(page);
      await page.goto('/');
      const item = page.locator('.statusbar .sb-machine[data-machine="pc"]');
      await expect(item).toHaveAttribute('data-state', 'offline');
      await item.click();
      await page.getByRole('button', { name: 'What’s wrong and how to fix it' }).click();
      await expect(page).toHaveURL(/\/settings$/);

      const help = page.locator('[data-machine-help="pc"]');
      await expect(help).toBeVisible();
      await expect(help.getByRole('heading', { name: 'The hub cannot reach this machine' })).toBeVisible();
      await expect(help).toContainText('the cause is not known');
      await expect(help).toContainText('20 min ago');
      // Only the pc's own OS (Linux here), and the commands each have a Copy button.
      await expect(help.locator('code', { hasText: 'systemctl --user status switchboard-runner' })).toBeVisible();
      await expect(help.locator('code', { hasText: 'launchctl' })).toHaveCount(0);
      await expect(help.getByRole('button', { name: 'Copy: npm run setup -- service install' })).toBeVisible();
      // The online mac has none.
      await expect(page.locator('[data-machine-help="mac"]')).toHaveCount(0);
      await noSeriousViolations(page);

      await page.unroute('**/api/machines');
      await help.getByRole('button', { name: 'Check again' }).click();
      await expect(help).toHaveCount(0);
      await machinesOnline(page);
    });

    test('Home names the way to the help on the offline machine only', async ({ page }) => {
      await pcOffline(page);
      await page.goto('/');
      await expect(page.locator('.home-machine[data-machine="pc"]').getByRole('button', { name: 'What’s wrong with the pc, and how to fix it' })).toBeVisible();
      await expect(page.locator('.home-machine[data-machine="mac"]').getByRole('button', { name: 'Open mac in Settings' })).toBeVisible();
    });
  });

  test.describe('on a phone', () => {
    test.use(PHONE);

    test('fits the screen: no sideways scrolling, commands wrap', async ({ page }) => {
      await pcOffline(page);
      await page.goto('/settings');
      const help = page.locator('[data-machine-help="pc"]');
      await help.scrollIntoViewIfNeeded();
      await expect(help).toBeVisible();
      const box = (await help.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      for (const copy of await help.getByRole('button', { name: /^Copy: / }).all()) {
        const b = (await copy.boundingBox())!;
        expect(b.x + b.width).toBeLessThanOrEqual(375);
      }
      await noSeriousViolations(page);
    });
  });
});
