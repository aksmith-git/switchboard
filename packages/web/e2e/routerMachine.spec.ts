import { expect, test } from '@playwright/test';

// Settings → Defaults → The router → Default machine: kept on the coordinator, and a line says where routers start now.

test.use({ viewport: { width: 1440, height: 900 } });

test('chooses the default router machine and says where routers start', async ({ page }) => {
  await page.goto('/settings');
  const row = page.locator('.set-row').filter({ hasText: 'Default machine' });
  const select = row.getByLabel('Default router machine');
  await expect(select).toHaveValue('');
  await expect(row).toContainText('Routers start on the mac.');
  await select.selectOption('mac');
  await expect.poll(async () => ((await (await page.request.get('/api/settings')).json()) as { routerMachine: string | null }).routerMachine).toBe('mac');
  await expect(row).toContainText('Routers start on the mac.');
  await page.reload();
  await expect(page.locator('.set-row').filter({ hasText: 'Default machine' }).getByLabel('Default router machine')).toHaveValue('mac');
  // Put it back: the other tests expect no default.
  await page.locator('.set-row').filter({ hasText: 'Default machine' }).getByLabel('Default router machine').selectOption('');
  await expect.poll(async () => ((await (await page.request.get('/api/settings')).json()) as { routerMachine: string | null }).routerMachine).toBeNull();
});
