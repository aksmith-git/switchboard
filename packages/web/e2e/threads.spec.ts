import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 7, P3 and P4 in the tree: the sort and group-by menus, the Pinned, group and Archived sections, and the thread
// actions (rename inline, pin, move to group, archive, delete with "Stop all and delete", copy link) in a row's
// right-click or long-press menu and the workspace's ⋯ menu; + reusing an empty thread.

const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
/** A thread's row: its name starts with the title (the glyph's or pin's label follows). */
const row = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${esc(title)}`) });
const section = (page: Page, label: string | RegExp) => tree(page).locator('.tree-section').filter({ hasText: label });
const rowMenu = async (page: Page, title: string) => {
  await row(page, title).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Thread actions' });
  await expect(menu).toBeVisible();
  return menu;
};
/** The titles of the thread rows starting with a prefix, top to bottom. */
const order = async (page: Page, prefix: string) =>
  (await tree(page).locator('.tree-thread .tree-title').allTextContents()).filter(t => t.startsWith(prefix));
const thread = async (page: Page, id: string) => (await (await page.request.get(`/api/threads/${id}`)).json()) as { thread: Record<string, unknown> };

async function longPress(page: Page, target: Locator): Promise<void> {
  // A touch lands on a point, not on an element. Late in a full run the tree holds many threads that re-sort as other
  // tests' tasks finish, so take the point only once the row is on screen and has stopped moving; otherwise the press can
  // land on a neighbour (seen once: the neighbour was renamed instead).
  await target.scrollIntoViewIfNeeded();
  let box = await target.boundingBox();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    const next = await target.boundingBox();
    if (box && next && next.x === box.x && next.y === box.y) break;
    box = next;
  }
  if (!box) throw new Error('no box');
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.describe('desktop', () => {
  test.use(DESKTOP);

  test('sorts by name or creation and groups by machine, project or nothing, kept after a reload', async ({ page }) => {
    await newThread(page, 'Order b');
    const a = await newThread(page, 'Order A');
    await newThread(page, 'Order c');
    await directTask(page, a, 'order task');
    await page.goto('/');
    await expect(row(page, 'Order c')).toBeVisible();

    await page.getByRole('button', { name: 'Sort by' }).click();
    const sortMenu = page.getByRole('menu', { name: 'Sort by' });
    await expect(sortMenu.getByRole('menuitemradio', { name: 'Recent activity' })).toHaveAttribute('aria-checked', 'true');
    await sortMenu.getByRole('menuitemradio', { name: 'Name' }).click();
    await expect.poll(() => order(page, 'Order ')).toEqual(['Order A', 'Order b', 'Order c']);

    await page.getByRole('button', { name: 'Sort by' }).click();
    await sortMenu.getByRole('menuitemradio', { name: 'Created' }).click();
    await expect.poll(() => order(page, 'Order ')).toEqual(['Order c', 'Order A', 'Order b']);

    await page.reload();
    await expect.poll(() => order(page, 'Order ')).toEqual(['Order c', 'Order A', 'Order b']);
    await page.getByRole('button', { name: 'Sort by' }).click();
    await expect(sortMenu.getByRole('menuitemradio', { name: 'Created' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    // Machine: Order A (a pc task) under the pc header, one level down; Order b (no task) stays at the top level.
    await page.getByRole('button', { name: 'Group by' }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: 'Machine' }).click();
    await expect(section(page, /^pc/)).toHaveAttribute('aria-level', '1');
    await expect(row(page, 'Order A')).toHaveAttribute('aria-level', '2');
    await expect(row(page, 'Order b')).toHaveAttribute('aria-level', '1');
    // A header folds its threads away, and keyboard Left from a thread steps out to it.
    await row(page, 'Order A').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(section(page, /^pc/)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(section(page, /^pc/)).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, 'Order A')).toHaveCount(0);
    await section(page, /^pc/).click();
    await expect(row(page, 'Order A')).toBeVisible();

    await page.getByRole('button', { name: 'Group by' }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: 'Project' }).click();
    await expect(section(page, /^demo/)).toContainText('pc');
    await expect(row(page, 'Order A')).toHaveAttribute('aria-level', '2');

    await page.getByRole('button', { name: 'Group by' }).click();
    await page.getByRole('menu', { name: 'Group by' }).getByRole('menuitemradio', { name: 'None' }).click();
    await expect(section(page, /^demo/)).toHaveCount(0);
    await expect(row(page, 'Order A')).toHaveAttribute('aria-level', '1');
  });

  test('opening threads and tasks keeps the order; sending a message moves its thread to the top', async ({ page }) => {
    const a = await newThread(page, 'Use a');
    const taskId = await directTask(page, a, 'use order task');
    await taskState(page, taskId, 'idle');
    const b = await newThread(page, 'Use b');
    await newThread(page, 'Use c');
    await page.goto('/');
    await machinesOnline(page);
    const recent = ['Use c', 'Use b', 'Use a'];
    await expect.poll(() => order(page, 'Use ')).toEqual(recent);

    // Clicking threads, and opening a task (each fetches the thread or task again), moves nothing.
    for (const [title, id] of [['Use a', a], ['Use b', b], ['Use a', a]]) {
      await row(page, title).click();
      await expect(page).toHaveURL(new RegExp(`/thread/${id}/`));
      await page.waitForLoadState('networkidle');
      expect(await order(page, 'Use ')).toEqual(recent);
    }
    await page.goto(`/thread/${a}/${taskId}`);
    await expect(page.locator('section.pane-task')).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(await order(page, 'Use ')).toEqual(recent);

    // A message in Use a's task puts Use a on top.
    const task = page.locator('section.pane-task');
    await task.getByRole('textbox', { name: 'Message to this task' }).fill('again');
    await task.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => order(page, 'Use ')).toEqual(['Use a', 'Use c', 'Use b']);
    await taskState(page, taskId, 'idle');

    // A message to Use b's Router puts Use b on top.
    await page.goto(`/thread/${b}/router`);
    const router = page.locator('section.pane-router');
    await router.getByRole('textbox', { name: 'Message' }).fill('hello');
    await router.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => order(page, 'Use ')).toEqual(['Use b', 'Use a', 'Use c']);
  });

  test('a new thread is named from its first message, and the tree shows the short title live', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const res = await page.request.post('/api/threads', { data: {} });
    const id = ((await res.json()) as { id: string; title: string }).id;
    await directTask(page, id, 'Autotitle the invoice totals report for March please');
    // The fake Claude names a thread by the first four words of its message (the @pc prefix never reaches it).
    await expect(tree(page).locator('.tree-thread .tree-title').filter({ hasText: /^Autotitle the invoice totals$/ })).toBeVisible();
    expect((await thread(page, id)).thread.title).toBe('Autotitle the invoice totals');
  });

  test('renames a thread inline: Enter saves, Esc cancels', async ({ page }) => {
    const id = await newThread(page, 'Inline before');
    await page.goto('/');
    let menu = await rowMenu(page, 'Inline before');
    await menu.getByRole('menuitem', { name: 'Rename…' }).click();
    const input = tree(page).getByRole('textbox', { name: 'Thread title' });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Inline before');
    await input.fill('Inline after');
    await input.press('Enter');
    await expect(row(page, 'Inline after')).toBeVisible();
    await expect(row(page, 'Inline after')).toBeFocused();
    await expect.poll(async () => (await thread(page, id)).thread.title).toBe('Inline after');

    menu = await rowMenu(page, 'Inline after');
    await menu.getByRole('menuitem', { name: 'Rename…' }).click();
    await input.fill('Never saved');
    await input.press('Escape');
    await expect(input).toHaveCount(0);
    await expect(row(page, 'Inline after')).toBeVisible();
    await expect(page).toHaveURL(/:7795\/$/);
    expect((await thread(page, id)).thread.title).toBe('Inline after');

    // F2 on a focused row renames too.
    await row(page, 'Inline after').focus();
    await page.keyboard.press('F2');
    await expect(input).toBeFocused();
    await input.press('Escape');
  });

  test('copies the thread link from the row menu', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const id = await newThread(page, 'Link me');
    await page.goto('/');
    const menu = await rowMenu(page, 'Link me');
    await menu.getByRole('menuitem', { name: 'Copy link' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Link copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`http://127.0.0.1:7795/thread/${id}/router`);
  });

  test('the workspace ⋯ menu has the same thread actions, with Move to group as a submenu', async ({ page }) => {
    const id = await newThread(page, 'Same actions');
    await page.goto(`/thread/${id}/router`);
    await page.getByRole('button', { name: 'Thread actions' }).click();
    const menu = page.getByRole('menu', { name: 'Thread actions' });
    for (const name of ['Rename…', 'Pin', 'Move to group', 'Defaults for new tasks', 'Archive', 'Copy link', 'Delete…']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
    }
    await menu.getByRole('menuitem', { name: 'Move to group' }).click();
    const sub = page.getByRole('menu', { name: 'Move to group' });
    // The submenu starts on its first choice: a group that other tests made, or New group… when there is none.
    await expect(sub.locator('[role^="menuitem"]:not(.menu-back)').first()).toBeFocused();
    await expect(sub.getByRole('menuitem', { name: 'New group…' })).toBeVisible();
    await expect(sub.getByRole('menuitemradio', { name: 'No group' })).toHaveAttribute('aria-checked', 'true');
    // Left (or Esc) goes back to the menu; Esc again closes it, and does not leave the thread.
    await page.keyboard.press('ArrowLeft');
    await expect(menu.getByRole('menuitem', { name: 'Rename…' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Thread actions' })).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));
  });

  test('pins a thread into the Pinned section, and unpins it', async ({ page }) => {
    const id = await newThread(page, 'Pin me');
    await page.goto('/');
    await (await rowMenu(page, 'Pin me')).getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(section(page, /^Pinned/)).toBeVisible();
    await expect(row(page, 'Pin me')).toHaveAttribute('aria-level', '2');
    await expect(row(page, 'Pin me').getByRole('img', { name: 'Pinned' })).toBeVisible();
    await expect.poll(async () => (await thread(page, id)).thread.pinned).toBe(true);
    // Pinned threads come first.
    const first = tree(page).getByRole('treeitem').first();
    await expect(first).toHaveClass(/tree-section-pinned/);

    await (await rowMenu(page, 'Pin me')).getByRole('menuitem', { name: 'Unpin' }).click();
    await expect(row(page, 'Pin me').getByRole('img', { name: 'Pinned' })).toHaveCount(0);
    await expect.poll(async () => (await thread(page, id)).thread.pinned).toBe(false);
  });

  test('groups: a new group, another thread moved in, the group renamed, then deleted (its threads stay)', async ({ page }) => {
    const one = await newThread(page, 'Grouped one');
    const two = await newThread(page, 'Grouped two');
    await page.goto('/');

    let menu = await rowMenu(page, 'Grouped one');
    await menu.getByRole('menuitem', { name: 'Move to group' }).click();
    await page.getByRole('menu', { name: 'Move to group' }).getByRole('menuitem', { name: 'New group…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' });
    await dialog.getByRole('textbox', { name: 'Group name' }).fill('Clients e2e');
    await dialog.getByRole('button', { name: 'Move' }).click();
    await expect(section(page, /^Clients e2e/)).toBeVisible();
    await expect(row(page, 'Grouped one')).toHaveAttribute('aria-level', '2');
    await expect.poll(async () => (await thread(page, one)).thread.group).toBe('Clients e2e');

    menu = await rowMenu(page, 'Grouped two');
    await menu.getByRole('menuitem', { name: 'Move to group' }).click();
    await page.getByRole('menu', { name: 'Move to group' }).getByRole('menuitemradio', { name: 'Clients e2e' }).click();
    await expect(section(page, /^Clients e2e/)).toContainText('2');
    await expect.poll(async () => (await thread(page, two)).thread.group).toBe('Clients e2e');

    await section(page, /^Clients e2e/).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Group actions' }).getByRole('menuitem', { name: 'Rename group…' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename group' });
    await rename.getByRole('textbox', { name: 'Group name' }).fill('Customers e2e');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(section(page, /^Customers e2e/)).toBeVisible();
    await expect(section(page, /^Clients e2e/)).toHaveCount(0);
    await expect.poll(async () => (await thread(page, one)).thread.group).toBe('Customers e2e');

    await section(page, /^Customers e2e/).click({ button: 'right' });
    await page.getByRole('menu', { name: 'Group actions' }).getByRole('menuitem', { name: 'Delete group', exact: true }).click();
    await expect(section(page, /^Customers e2e/)).toHaveCount(0);
    await expect(row(page, 'Grouped one')).toHaveAttribute('aria-level', '1');
    await expect.poll(async () => (await thread(page, two)).thread.group).toBeNull();
  });

  test('archives a thread into the collapsed Archived section, and unarchives it', async ({ page }) => {
    const id = await newThread(page, 'Archive me');
    await page.goto('/');
    await (await rowMenu(page, 'Archive me')).getByRole('menuitem', { name: 'Archive' }).click();
    const archived = section(page, /^Archived \(\d+\)/);
    await expect(archived).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, 'Archive me')).toHaveCount(0);
    await expect.poll(async () => typeof (await thread(page, id)).thread.archivedAt).toBe('string');

    await archived.click();
    await expect(row(page, 'Archive me')).toHaveAttribute('aria-level', '2');
    await (await rowMenu(page, 'Archive me')).getByRole('menuitem', { name: 'Unarchive' }).click();
    await expect(row(page, 'Archive me')).toHaveAttribute('aria-level', '1');
    await expect.poll(async () => (await thread(page, id)).thread.archivedAt).toBeNull();
  });

  test('a live update while a row menu is open keeps the arrow-key position', async ({ page }) => {
    await newThread(page, 'Menu focus');
    const other = await newThread(page, 'Menu other');
    await page.goto('/');
    const menu = await rowMenu(page, 'Menu focus');
    const items = menu.getByRole('menuitem');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(2)).toBeFocused();
    // Another thread changes: the tree draws again with the menu open.
    await page.request.patch(`/api/threads/${other}`, { data: { title: 'Menu other, renamed' } });
    await expect(row(page, 'Menu other, renamed')).toBeVisible();
    await expect(items.nth(2)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(3)).toBeFocused();
    await page.keyboard.press('Escape');
  });

  test('a long submenu scrolls inside the window on a short screen', async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 300 });
    await newThread(page, 'Menu short');
    await page.goto('/');
    const menu = await rowMenu(page, 'Menu short');
    await menu.getByRole('menuitem', { name: 'Defaults for new tasks' }).click();
    const defaults = page.getByRole('menu', { name: 'Defaults for new tasks' });
    const box = (await defaults.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(300);
    // Its last choice is reachable by scrolling the menu.
    const last = defaults.getByRole('menuitemradio', { name: 'Max' });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    expect(await defaults.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  });

  test('Show archived off in Settings leaves the Archived section out of the tree', async ({ page }) => {
    await newThread(page, 'Not archived');
    const id = await newThread(page, 'Archived, hidden');
    await page.request.patch(`/api/threads/${id}`, { data: { archived: true } });
    await page.goto('/');
    await expect(section(page, /^Archived \(\d+\)/)).toHaveCount(1);

    await page.goto('/settings');
    const toggle = page.locator('.page-settings').getByRole('switch', { name: 'Show archived' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await page.goto('/');
    await expect(row(page, 'Not archived')).toBeVisible();
    await expect(section(page, /^Archived/)).toHaveCount(0);

    await page.goto('/settings');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.goto('/');
    await expect(section(page, /^Archived \(\d+\)/)).toHaveCount(1);
    await page.evaluate(() => localStorage.removeItem('switchboard.showArchived'));
  });

  test('deletes a thread after asking, and leaves its page', async ({ page }) => {
    const id = await newThread(page, 'Delete me');
    await page.goto(`/thread/${id}/router`);
    await page.getByRole('button', { name: 'Thread actions' }).click();
    await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Delete…' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete this thread?' });
    await expect(confirm).toContainText('Claude’s session files stay on the machines');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(row(page, 'Delete me')).toBeVisible();

    await page.getByRole('button', { name: 'Thread actions' }).click();
    await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Delete…' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(row(page, 'Delete me')).toHaveCount(0);
    await expect(page).toHaveURL(/:7795\/$/);
    // The row goes at once; the coordinator finishes the delete just after.
    await expect.poll(async () => (await page.request.get(`/api/threads/${id}`)).status()).toBe(404);
  });

  // The page's route() only sees requests the page makes itself: with the service worker on, it makes the DELETE and the
  // route never fires, so the delete really happened.
  test.describe('with the service worker off', () => {
    test.use({ serviceWorkers: 'block' });

    test('a delete shows at once, and one the coordinator refuses brings the thread back with the error', async ({ page }) => {
      const id = await newThread(page, 'Optimistic delete');
      await page.goto('/');
      // The DELETE is held until the row is checked, then refused.
      let answer!: () => void;
      const answered = new Promise<void>(r => { answer = r; });
      await page.route(`**/api/threads/${id}`, async route => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        await answered;
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'offline', message: 'the mac is offline' } }) });
      });
      await (await rowMenu(page, 'Optimistic delete')).getByRole('menuitem', { name: 'Delete…' }).click();
      await page.getByRole('alertdialog', { name: 'Delete this thread?' }).getByRole('button', { name: 'Delete' }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(row(page, 'Optimistic delete')).toHaveCount(0);
      answer();
      await expect(row(page, 'Optimistic delete')).toBeVisible();
      await expect(page.getByRole('alert').filter({ hasText: 'the mac is offline' })).toBeVisible();
      await page.unrouteAll();
      expect((await page.request.delete(`/api/threads/${id}`)).status()).toBe(204);
    });
  });

  test('a thread with a running task offers Stop all and delete', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const id = await newThread(page, 'Busy delete');
    const release = join(mkdtempSync(join(tmpdir(), 'sb-del-')), 'release');
    const taskId = await directTask(page, id, `hold ${release}`);
    await taskState(page, taskId, 'working');
    try {
      await page.goto('/');
      await (await rowMenu(page, 'Busy delete')).getByRole('menuitem', { name: 'Delete…' }).click();
      await page.getByRole('alertdialog', { name: 'Delete this thread?' }).getByRole('button', { name: 'Delete' }).click();
      const busy = page.getByRole('alertdialog', { name: 'Tasks are still running' });
      await expect(busy).toBeVisible();
      await expect(row(page, 'Busy delete')).toBeVisible();
      await busy.getByRole('button', { name: 'Stop all and delete' }).click();
      await expect(row(page, 'Busy delete')).toHaveCount(0);
      await expect.poll(async () => (await page.request.get(`/api/threads/${id}`)).status()).toBe(404);
    } finally {
      writeFileSync(release, 'go');
    }
  });

  test('New thread opens the empty untitled thread instead of making another', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    await page.locator('.sidebar-head').getByRole('button', { name: 'New thread' }).click();
    await expect(page).toHaveURL(/\/thread\/[0-9a-f-]{36}\/router$/);
    const first = page.url();
    await page.goto('/');
    await page.locator('.sidebar-head').getByRole('button', { name: 'New thread' }).click();
    await expect(page).toHaveURL(first);
  });
});

test.describe('phone', () => {
  test.use(PHONE);

  test('a long press opens the row menu without opening the thread; a tap still opens it', async ({ page }) => {
    const id = await newThread(page, 'Press me');
    await page.goto('/');
    await longPress(page, row(page, 'Press me'));
    const menu = page.getByRole('menu', { name: 'Thread actions' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Rename…' })).toBeVisible();
    await expect(page).toHaveURL(/:7795\/$/);
    // The menu stays inside the window and its items are 44 px tall on touch.
    const box = await menu.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 375).toBe(true);
    expect((await menu.getByRole('menuitem', { name: 'Rename…' }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await row(page, 'Press me').tap();
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));
  });

  test('renames inline from a long press', async ({ page }) => {
    const id = await newThread(page, 'Phone rename');
    await page.goto('/');
    await longPress(page, row(page, 'Phone rename'));
    await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Rename…' }).tap();
    const input = tree(page).getByRole('textbox', { name: 'Thread title' });
    await input.fill('Phone renamed');
    await input.press('Enter');
    await expect(row(page, 'Phone renamed')).toBeVisible();
    await expect.poll(async () => (await thread(page, id)).thread.title).toBe('Phone renamed');
  });

  test('pins from a long press', async ({ page }) => {
    await newThread(page, 'Phone pin');
    await page.goto('/');
    await longPress(page, row(page, 'Phone pin'));
    await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: 'Pin', exact: true }).tap();
    await expect(section(page, /^Pinned/)).toBeVisible();
    await expect(row(page, 'Phone pin')).toHaveAttribute('aria-level', '2');
  });
});
