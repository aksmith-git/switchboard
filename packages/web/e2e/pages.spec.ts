import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// The pages (plan 6 WP4): Recent sessions as a tree, the usage bars, Settings, and the thread switcher. The test server
// seeds two Claude Code sessions on the pc's "demo" (scripts/e2e-server.ts): "Look at the failing test", changed just
// now (so it is open elsewhere), and "Tidy the README", an hour and a half old. The mac's "ios" has none.

const SIZES = [
  { name: 'phone', width: 375, height: 812, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
] as const;

/** The page's content fits its width: nothing scrolls sideways. */
async function noSideScroll(page: Page): Promise<void> {
  const over = await page.locator('.page').evaluate(el => el.scrollWidth - el.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
}

/** A usage reading arrives with a finished turn (the fake Claude reports 17 % and 64 %). */
async function usageReading(page: Page): Promise<void> {
  const threadId = await newThread(page, 'Usage reading');
  const taskId = await directTask(page, threadId, 'hello usage');
  await taskState(page, taskId, 'idle');
}

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test('Recent sessions: machine → project → sessions, newest first, with the open-elsewhere marker', async ({ page }) => {
      await page.goto('/sessions');
      await machinesOnline(page);
      const tree = page.getByRole('tree', { name: 'Recent sessions' });
      await expect(tree).toBeVisible();
      // Machines start open; projects load when opened.
      await expect(tree.getByRole('treeitem', { name: /^pc/ })).toHaveAttribute('aria-expanded', 'true');
      const demo = tree.getByRole('treeitem', { name: /^demo/ });
      await expect(demo).toHaveAttribute('aria-expanded', 'false');
      await demo.click();
      await expect(demo).toHaveAttribute('aria-expanded', 'true');
      const sessions = tree.locator('[data-kind="session"]');
      await expect(sessions).toHaveCount(2);
      await expect(sessions.nth(0)).toContainText('Look at the failing test');
      await expect(sessions.nth(0).locator('.stree-open')).toBeVisible();
      await expect(sessions.nth(1)).toContainText('Tidy the README');
      await expect(sessions.nth(1).locator('.stree-open')).toHaveCount(0);
      // The mac's project has none.
      await tree.getByRole('treeitem', { name: /^ios/ }).click();
      await expect(tree.getByText('No sessions in this project yet.')).toBeVisible();
      if (size.touch) {
        // 44 px rows on touch.
        expect(Math.round((await demo.boundingBox())!.height)).toBe(44);
      } else {
        // On Desktop it is the sidebar view, with the rail on Recent sessions.
        await expect(page.locator('.pane-side .sidebar').getByRole('tree', { name: 'Recent sessions' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Recent sessions' })).toHaveAttribute('aria-current', 'true');
      }
      if (size.touch) await noSideScroll(page);
    });

    test('Usage: one bar per limit, with its values, and when it was read', async ({ page }) => {
      await usageReading(page);
      await page.goto('/usage');
      // Each machine has its own reading (its own account): the page labels them. The task above ran on the pc.
      await expect(page.locator('.page-usage').getByRole('region', { name: 'pc' })).toBeVisible();
      const main = page.locator('.page-usage [data-machine="pc"]');
      const session = main.getByRole('progressbar', { name: 'Session (5hr) usage' });
      const weekly = main.getByRole('progressbar', { name: 'Weekly (7 day) usage' });
      await expect(session).toHaveAttribute('aria-valuenow', '17');
      await expect(weekly).toHaveAttribute('aria-valuenow', '64');
      await expect(weekly).toHaveAttribute('aria-valuemin', '0');
      await expect(weekly).toHaveAttribute('aria-valuemax', '100');
      await expect(weekly).toHaveAttribute('aria-valuetext', /^64%, resets /);
      await expect(main.locator('.ubar[data-limit="seven_day"] .ubar-pct')).toHaveText('64%');
      // The fill is the value's width of the track, muted below 80 %.
      const ratio = await weekly.evaluate(el => (el.firstElementChild as HTMLElement).getBoundingClientRect().width / el.getBoundingClientRect().width);
      expect(ratio).toBeCloseTo(0.64, 2);
      await expect(main.locator('.ubar[data-limit="seven_day"]')).toHaveClass(/ubar-muted/);
      await expect(main.getByText(/^As of .*(just now|ago)$/)).toBeVisible();
      await noSideScroll(page);
      // The status bar's weekly figure.
      await expect(page.locator('.statusbar .sb-usage')).toContainText('64%');
      if (!size.touch) {
        // The sidebar's USAGE view uses the same bars.
        // With nothing open it shows the machine read most recently, labelled.
        const view = page.locator('[data-view="usage"]');
        await expect(view.locator('.usage-machine')).toHaveText('pc');
        await expect(view.getByRole('progressbar', { name: 'Weekly (7 day) usage' })).toHaveAttribute('aria-valuenow', '64');
      }
    });

    test('Settings: machines, notifications, appearance and install, each section folding and remembered', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      for (const title of ['Machines', 'Notifications', 'Appearance']) {
        await expect(settings.getByRole('button', { name: title, exact: true })).toHaveAttribute('aria-expanded', 'true');
      }
      const pc = settings.locator('.machine[data-machine="pc"]');
      await expect(pc.locator('.machine-state')).toHaveText('Online');
      await expect(pc.locator('dd').filter({ hasText: 'pc-host' })).toBeVisible();
      await expect(pc.locator('dd').filter({ hasText: '9.9.9' })).toBeVisible();
      await expect(pc.locator('dd').filter({ hasText: '0.0.0-test' })).toBeVisible();
      await expect(pc.getByRole('button', { name: '1 project, show' })).toBeVisible();
      await expect(settings.getByRole('switch', { name: 'Usage alerts' })).toBeVisible();
      if (size.touch) expect(Math.round((await settings.getByRole('switch', { name: 'Usage alerts' }).boundingBox())!.height)).toBe(44);
      await noSideScroll(page);
      // Install starts folded; it opens, and stays open after a reload.
      await expect(settings.getByText('Add to Home Screen')).toHaveCount(0);
      await settings.getByRole('button', { name: 'Install', exact: true }).click();
      await expect(settings.getByText('Add to Home Screen')).toBeVisible();
      await page.reload();
      await expect(page.locator('.page-settings').getByRole('button', { name: 'Install', exact: true })).toHaveAttribute('aria-expanded', 'true');
      // A section that starts open folds, and stays folded.
      await page.locator('.page-settings').getByRole('button', { name: 'Notifications', exact: true }).click();
      await page.reload();
      await expect(page.locator('.page-settings').getByRole('button', { name: 'Notifications', exact: true })).toHaveAttribute('aria-expanded', 'false');
    });
  });
}

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('Theme: Device, Light and Dark set data-theme and theme-color', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/settings');
    const theme = page.getByRole('radiogroup', { name: 'Theme' });
    const meta = page.locator('meta[name="theme-color"]');
    await expect(theme.getByRole('radio', { name: 'Device' })).toHaveAttribute('aria-checked', 'true');
    await theme.getByRole('radio', { name: 'Dark' }).click();
    await expect(meta).toHaveAttribute('content', '#1f1f1f');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // Arrow keys move the choice, as in a native radio group.
    await page.keyboard.press('ArrowLeft');
    await expect(theme.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
    await expect(meta).toHaveAttribute('content', '#ffffff');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Device' }).click();
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(meta).toHaveAttribute('content', '#1f1f1f');
  });

  test('Continue as a copy forks a session into a new task and opens its tab; Resume here is off while it is open elsewhere', async ({ page }) => {
    await page.goto('/sessions');
    await machinesOnline(page);
    const tree = page.getByRole('tree', { name: 'Recent sessions' });
    await tree.getByRole('treeitem', { name: /^demo/ }).click();
    const busy = tree.getByRole('treeitem', { name: /Look at the failing test/ });
    await busy.click();
    await expect(busy).toHaveAttribute('aria-expanded', 'true');
    const busyDetail = tree.getByRole('group', { name: /Look at the failing test: preview/ });
    await expect(busyDetail.locator('.pv-text')).toHaveText(['Look at the failing test']);
    await expect(busyDetail.getByRole('button', { name: 'Resume here', exact: true })).toBeDisabled();
    await expect(busyDetail.getByText(/probably open somewhere else/)).toBeVisible();
    await expect(busyDetail.getByRole('button', { name: 'Continue as a copy', exact: true })).toBeEnabled();
    // The longer names fit: neither button's text runs past its edge.
    for (const b of await busyDetail.locator('.stree-actions .btn').all()) {
      expect(await b.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    }

    const readme = tree.getByRole('treeitem', { name: /Tidy the README/ });
    await readme.click();
    const detail = tree.getByRole('group', { name: /Tidy the README: preview/ });
    await expect(detail.locator('.pv-text')).toHaveText(['Tidy the README', 'Also fix the typo in the intro']);
    await expect(detail.getByRole('button', { name: 'Resume here', exact: true })).toBeEnabled();
    const [res] = await Promise.all([
      page.waitForResponse(r => r.url().includes('/continue') && r.request().method() === 'POST'),
      detail.getByRole('button', { name: 'Continue as a copy', exact: true }).click(),
    ]);
    expect(res.status()).toBe(201);
    expect(JSON.parse(res.request().postData()!)).toEqual({ machine: 'pc', project: 'demo', fork: true });
    const task = (await res.json()) as { id: string; threadId: string; title: string };
    await expect(page).toHaveURL(new RegExp(`/thread/${task.threadId}/${task.id}$`));
    await expect(page.getByRole('tab', { name: /Tidy the README/ })).toHaveAttribute('aria-selected', 'true');
    expect(task.title).toBe('Tidy the README');
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the sessions tree works with the arrow keys', async ({ page }) => {
    await page.goto('/sessions');
    await machinesOnline(page);
    const tree = page.getByRole('tree', { name: 'Recent sessions' });
    const mac = tree.getByRole('treeitem', { name: /^mac/ });
    await mac.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(mac).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowRight');
    await expect(mac).toHaveAttribute('aria-expanded', 'true');
    // Down to pc, its project, then open the project and step into its newest session.
    const items = tree.getByRole('treeitem');
    const order = await items.evaluateAll(els => els.map(e => (e as HTMLElement).dataset.row));
    expect(order.slice(0, 2)).toEqual(['m:mac', 'p:mac/ios']);
    await page.keyboard.press('End');
    const demo = tree.getByRole('treeitem', { name: /^demo/ });
    await expect(demo).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(demo).toHaveAttribute('aria-expanded', 'true');
    await expect(tree.locator('[data-kind="session"]')).toHaveCount(2);
    await page.keyboard.press('ArrowRight');
    const newest = tree.getByRole('treeitem', { name: /Look at the failing test/ });
    await expect(newest).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(newest).toHaveAttribute('aria-expanded', 'true');
    await expect(tree.getByRole('group', { name: /Look at the failing test: preview/ })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(newest).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowLeft');
    await expect(demo).toBeFocused();
    // One row in the Tab order.
    await expect(tree.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);
  });

  test("a machine's popover in the status bar opens Settings on that machine", async ({ page }) => {
    await page.goto('/settings');
    await machinesOnline(page);
    const head = page.locator('.page-settings .machine-head[data-machine-row="mac"]');
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await page.locator('.page-settings').getByRole('button', { name: 'Machines', exact: true }).click();
    await page.goto('/');
    await page.locator('.statusbar .sb-machine[data-machine="mac"]').click();
    await page.getByRole('dialog', { name: 'mac stats' }).getByRole('button', { name: 'Open mac in Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    await expect(head).toBeFocused();
    await expect(page.locator('.page-settings .machine[data-machine="mac"]').getByRole('button', { name: '2 projects, show' })).toBeVisible();
  });

  test('the palette filters threads, moves with the arrow keys, opens with Enter and closes with Esc', async ({ page }) => {
    const one = await newThread(page, 'Zebra crossing');
    const two = await newThread(page, 'Zebra stripes');
    await newThread(page, 'Unrelated thread');
    await page.goto('/');
    await machinesOnline(page);
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    const input = dialog.getByRole('combobox', { name: 'Search threads, tasks, projects and commands' });
    await expect(input).toBeFocused();
    await input.fill('zebra');
    const options = dialog.getByRole('group', { name: 'Threads' }).getByRole('option');
    await expect(options).toHaveCount(2);
    // Newest first: "Zebra stripes" was made last.
    await expect(options.nth(0)).toContainText('Zebra stripes');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(options.nth(0)).toContainText('No tasks');
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', (await options.nth(1).getAttribute('id'))!);
    await input.fill('zebra cr');
    await expect(options).toHaveCount(1);
    await input.fill('nothing like this');
    await expect(dialog.getByText('Nothing matches.')).toBeVisible();
    await input.fill('zebra');
    await page.keyboard.press('ArrowUp');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/thread/${one}/router$`));
    // Esc closes without moving.
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/thread/${one}/router$`));
    // A click opens a row.
    await page.locator('.rail').getByRole('button', { name: 'Switch thread' }).click();
    await dialog.getByRole('combobox').fill('stripes');
    await dialog.getByRole('option', { name: /Zebra stripes/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${two}/router$`));
  });
});
