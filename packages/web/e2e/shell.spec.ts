import { expect, test, type Page } from '@playwright/test';
import { directTask, newThread, expandInTree } from './helpers.ts';

// The home-screen shell (spec section 8) and the sizes of D8: theme-color is the colour of the top bar in each theme,
// the document never scrolls, touch gets 44 px targets and a fine pointer gets compact rows.

const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;

async function heights(page: Page, selector: string): Promise<number[]> {
  return page.locator(selector).evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
}

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  for (const scheme of ['light', 'dark'] as const) {
    test(`theme-color is the top bar's colour (${scheme}), and the document never scrolls`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      const threadId = await newThread(page, 'Shell rules');
      await page.goto(`/thread/${threadId}/router`);
      await expect(page.locator('.topbar')).toBeVisible();
      const meta = await page.locator('meta[name="theme-color"]').getAttribute('content');
      expect(meta).toBe(scheme === 'dark' ? '#1f1f1f' : '#ffffff');
      for (const el of ['.topbar', '.shell']) {
        expect(await page.locator(el).first().evaluate(e => getComputedStyle(e).backgroundColor)).toBe(rgb(meta!));
      }
      const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight, inner: window.innerHeight }));
      expect(scroll).toBeLessThanOrEqual(inner);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.shell')!).position)).toBe('fixed');
    });
  }

  test('touch targets are 44 px: tabs, tree rows, top bar and status bar buttons', async ({ page }) => {
    const threadId = await newThread(page, 'Targets');
    await directTask(page, threadId, 'a task');
    await page.goto(`/thread/${threadId}/router`);
    await expect(page.getByRole('tab')).toHaveCount(2);
    for (const h of [...await heights(page, '[role="tab"]'), ...await heights(page, '.topbar button'), ...await heights(page, '.statusbar button')]) {
      expect(h).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole('button', { name: 'Back to threads' }).click();
    await expect(page.getByRole('treeitem').first()).toBeVisible();
    for (const h of await heights(page, '[role="treeitem"]')) expect(h).toBeGreaterThanOrEqual(40);
    expect(Math.min(...await heights(page, '.tree-thread'))).toBeGreaterThanOrEqual(44);
  });
});

test('a thread that needs the user starts expanded until they collapse it, and the bell count is in warn', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const threadId = await newThread(page, 'Needs a yes');
  await directTask(page, threadId, 'tool Bash {"command":"echo expanded"}');
  await page.goto('/');
  const row = page.locator(`[data-row="${threadId}"]`);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  const bell = page.locator('.statusbar .sb-bell');
  await expect(bell.locator('.mono')).toBeVisible();
  expect(await bell.evaluate(e => getComputedStyle(e).color))
    .toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--sb-warn').trim()).then(rgb));
  await row.locator('.tree-twisty').click();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a fine pointer gets the compact sizes: 35 px tabs, 26 px thread rows, a 24 px status bar', async ({ page }) => {
    const threadId = await newThread(page, 'Compact rows');
    await directTask(page, threadId, 'a task');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/router`);
    // Only this thread's task: other tests' threads that need the user are expanded too.
    const ownTasks = `[data-row="${threadId}"] + [role="group"] .tree-task`;
    await expect(page.locator(ownTasks)).toHaveCount(1);
    expect(new Set(await heights(page, '[role="tab"]'))).toEqual(new Set([35]));
    expect(await heights(page, '.tree-thread')).toContain(26);
    expect(await heights(page, ownTasks)).toEqual([24]);
    expect(new Set(await heights(page, '.statusbar button'))).toEqual(new Set([24]));
  });
});
