import { existsSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// The cat test page (/cat-test, src/companion/CatTest.tsx) on a phone: the real cat, a button for each clip, state and
// transition, playback controls and notes kept in this browser. WebGL in headless Chromium comes from SwiftShader.

// The model is not in the repo (src/companion/model.ts): without one the app has no cat and no link to this page.
test.skip(!existsSync(new URL('../public/companion/cat.glb', import.meta.url)), 'no companion model installed');

test.use({
  viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
});

test('Settings links to the cat test page, which keeps its address', async ({ page }) => {
  await page.goto('/settings');
  await page.locator('[data-settings="cat-test"]').click();
  await expect(page).toHaveURL(/\/cat-test$/);
  await expect(page.getByRole('heading', { name: 'Cat test' })).toBeVisible();
  await expect(page.locator('[data-cat-test-mode="live"] .companion')).toHaveCount(1);
});

test('plays a clip, holds it, plays a state row and goes back to automatic', async ({ page }) => {
  await page.goto('/cat-test');
  const cat = page.locator('.cat-test-cat .companion');
  await expect(cat).toHaveAttribute('data-companion-ready', 'true', { timeout: 30_000 });

  await page.locator('[data-cat-test-item="clip-Smug"]').click();
  await expect(cat).toHaveAttribute('data-clip', 'Smug');
  await expect(cat.locator('.companion-line2')).toHaveText('Looping');
  await page.getByRole('radio', { name: 'Once & hold' }).click();
  await expect(cat.locator('.companion-line2')).toHaveText('Once, then held');
  await page.getByRole('radio', { name: '0.25×' }).click();
  await expect(cat).toHaveAttribute('data-clip', 'Smug');

  await page.locator('[data-cat-test-item="mood-alert"]').click();
  await expect(cat).toHaveAttribute('data-companion-state', 'alert');
  await expect(cat.locator('.companion-line1')).toHaveText('Ears up');

  await page.locator('[data-cat-test-item="seq-sleep"]').click();
  await expect(cat).toHaveAttribute('data-clip', 'Idle');

  await page.getByRole('button', { name: 'Back to automatic' }).click();
  await expect(page.locator('[data-cat-test-mode="live"] .companion')).toHaveCount(1);
});

test('keeps notes in this browser and copies them all', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/cat-test');
  await page.evaluate(() => localStorage.removeItem('switchboard.catTest.notes'));
  await page.reload();
  await page.locator('[data-cat-test-item="clip-Wink"]').click();
  await page.getByLabel('Note on Wink').fill('a bit slow');
  await page.getByLabel('General note').fill('love him');
  await page.reload();
  await page.locator('[data-cat-test-item="clip-Wink"]').click();
  await expect(page.getByLabel('Note on Wink')).toHaveValue('a bit slow');
  await page.getByRole('button', { name: 'Copy all notes (2)' }).click();
  await expect(page.getByRole('status')).toHaveText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('General: love him');
  expect(text).toContain('- Wink: a bit slow');
});

for (const theme of ['Light', 'Dark']) {
  test(`has no serious accessibility problems (${theme})`, async ({ page }) => {
    await page.goto('/cat-test');
    await page.getByRole('radio', { name: theme }).click();
    const results = await new AxeBuilder({ page }).analyze();
    const bad = results.violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
    expect(bad.map(v => `${v.id}: ${v.nodes.map(n => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}
