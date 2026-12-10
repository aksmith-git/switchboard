import { expect, test } from '@playwright/test';

// The home-screen app opens offline: the service worker caches the whole build when it installs, and saves each
// API answer it passes on. So after an online visit, a relaunch with no network draws the app with the last known
// threads, and says it is reconnecting.

test.use({ viewport: { width: 375, height: 812 } });

test('opens offline on the last known threads, showing that it is reconnecting', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('.statusbar .sb-machine[data-state="online"]')).toHaveCount(2);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  // The first visit is not controlled yet; clients.claim() makes it so.
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.evaluate(async () => {
    const res = await fetch('/api/threads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Offline check' }) });
    if (!res.ok) throw new Error(`POST /api/threads: ${res.status}`);
  });
  // An online visit through the worker, which saves the API answers.
  await page.reload();
  await expect(page.getByText('Offline check')).toBeVisible();

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.shell')).toHaveAttribute('data-layout', 'compact');
  await expect(page.locator('#boot-error')).toHaveCount(0);
  await expect(page.locator('.statusbar').getByRole('button', { name: /Reconnecting/ })).toBeVisible();
  await expect(page.getByText('Offline check')).toBeVisible();
  await context.setOffline(false);
});
