import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 8, B2 and B3: the bulk thread actions in the THREADS view's ⋯ (the phone's top bar ⋯), the group and Archived
// headers' menus and the palette; the confirmations; the result toast; all against the coordinator's POST
// /api/threads/bulk. Only the error toast answers the endpoint in the page (a 400 the real one has no reason to give).
// These tests archive and delete threads across the shared e2e server (Delete all threads empties it): the specs after
// this one make their own threads.

const PHONE = { name: 'phone', width: 375, height: 812, touch: true } as const;
const DESKTOP = { name: 'desktop', width: 1440, height: 900, touch: false } as const;

interface BulkBody { action: string; ids: string[]; stop?: boolean }

// The threads these tests make are deleted afterwards (stopping their tasks), so the specs after this one see a tree
// like the one they expect (no extra pinned threads on top, no long list).
const created: string[] = [];
async function made(page: Page, title: string): Promise<string> {
  const id = await newThread(page, title);
  created.push(id);
  return id;
}
test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) await request.delete(`/api/threads/${id}?stop=1`);
});

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
const row = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${esc(title)}`) });
const section = (page: Page, label: RegExp) => tree(page).locator('.tree-section').filter({ hasText: label });
const toast = (page: Page) => page.locator('.toast');

/** The next POST /api/threads/bulk's body (the request still goes to the coordinator). */
function nextBulk(page: Page): Promise<BulkBody> {
  return page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/api/threads/bulk')
    .then(r => JSON.parse(r.postData() ?? '{}') as BulkBody);
}

const threadOf = async (page: Page, id: string) => (await page.request.get(`/api/threads/${id}`));
const archivedAt = async (page: Page, id: string) => ((await (await threadOf(page, id)).json()) as { thread: { archivedAt: string | null } }).thread.archivedAt;

/** A task that keeps working until release() (the fake Claude's "hold <file>"). */
async function heldTask(page: Page, threadId: string): Promise<{ taskId: string; release: () => void }> {
  const file = join(mkdtempSync(join(tmpdir(), 'sb-bulk-')), 'release');
  const taskId = await directTask(page, threadId, `hold ${file}`);
  await taskState(page, taskId, 'working');
  return { taskId, release: () => writeFileSync(file, 'go') };
}

async function longPress(page: Page, target: Locator): Promise<void> {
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

/** A header's menu: right-click on desktop, a long press on the phone. */
async function headerMenu(page: Page, header: Locator, touch: boolean, name: string): Promise<Locator> {
  if (touch) await longPress(page, header);
  else await header.click({ button: 'right' });
  const menu = page.getByRole('menu', { name });
  await expect(menu).toBeVisible();
  return menu;
}

/** The ⋯ with the bulk actions: the THREADS view header's, or the top bar's on the phone. */
async function listMenu(page: Page, touch: boolean): Promise<Locator> {
  const button = touch ? page.locator('.topbar-threads').getByRole('button', { name: 'Thread list actions' })
    : page.locator('[data-view="threads"]').getByRole('button', { name: 'Thread list actions' });
  await button.click();
  const menu = page.getByRole('menu', { name: 'Thread list actions' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Confirms the dialog if one asks first (archives ask only over 10 threads, and the e2e server's count varies). */
async function confirmIfAsked(page: Page, button: string): Promise<void> {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.or(toast(page)).first()).toBeVisible();
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: button, exact: true }).click();
}

/** The number in a dialog's heading ("Delete all 12 threads?"). */
const headingCount = async (dialog: Locator) => Number((await dialog.getByRole('heading').textContent())!.match(/\d+/)![0]);

for (const size of [PHONE, DESKTOP]) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test('archive all finished: the running and pinned threads stay', async ({ page }) => {
      await page.goto('/');
      await machinesOnline(page);
      const tag = `${size.name} ${Date.now()}`;
      const done = await made(page, `Finished ${tag}`);
      const pinned = await made(page, `Pinned ${tag}`);
      await page.request.patch(`/api/threads/${pinned}`, { data: { pinned: true } });
      const busy = await made(page, `Busy ${tag}`);
      const held = await heldTask(page, busy);
      try {
        await page.reload();
        await expect(row(page, `Finished ${tag}`)).toBeVisible();
        // The phone has the ⋯ in its top bar, not in the view header.
        await expect(page.locator('[data-view="threads"]').getByRole('button', { name: 'Thread list actions' })).toHaveCount(size.touch ? 0 : 1);
        const menu = await listMenu(page, size.touch);
        await expect(menu.getByRole('menuitem')).toHaveText([
          /^Archive all finished threads\d+$/, /^Archive all threads…\d+$/, /^Unarchive all\d+$/, /^Delete all archived…\d+$/, /^Delete all threads…\d+$/,
        ]);
        const body = nextBulk(page);
        await menu.getByRole('menuitem', { name: 'Archive all finished threads' }).click();
        await confirmIfAsked(page, 'Archive');
        const sent = await body;
        expect(sent.action).toBe('archive');
        expect(sent.stop).toBeUndefined();
        expect(sent.ids).toContain(done);
        expect(sent.ids).not.toContain(busy);
        expect(sent.ids).not.toContain(pinned);
        await expect(toast(page)).toHaveText(`Archived ${sent.ids.length} thread${sent.ids.length === 1 ? '' : 's'}.`);
        await expect(toast(page)).toHaveAttribute('role', 'status');
        await expect(row(page, `Finished ${tag}`)).toHaveCount(0);
        await expect(row(page, `Busy ${tag}`)).toBeVisible();
        await expect(row(page, `Pinned ${tag}`)).toBeVisible();
        expect(typeof await archivedAt(page, done)).toBe('string');
        expect(await archivedAt(page, busy)).toBeNull();
        expect(await archivedAt(page, pinned)).toBeNull();
      } finally {
        held.release();
        await taskState(page, held.taskId, 'idle');
      }
    });

    test('delete all archived: the Archived header asks with the count and sends Stop running tasks', async ({ page }) => {
      const tag = `${size.name} ${Date.now()}`;
      const id = await made(page, `Archived ${tag}`);
      await page.request.patch(`/api/threads/${id}`, { data: { archived: true } });
      await page.goto('/');
      const menu = await headerMenu(page, section(page, /^Archived \(\d+\)/), size.touch, 'Archived actions');
      await expect(menu.getByRole('menuitem')).toHaveText(['Unarchive all', 'Delete all archived…']);
      await menu.getByRole('menuitem', { name: 'Delete all archived…' }).click();
      const dialog = page.getByRole('alertdialog', { name: /^Delete \d+ threads? archived\?$/ });
      await expect(dialog).toBeVisible();
      const count = await headingCount(dialog);
      await expect(dialog).toContainText('Claude’s session files stay on the machines');
      // No typed count for this one, and no Include pinned.
      await expect(dialog.getByRole('textbox')).toHaveCount(0);
      await expect(dialog.getByRole('checkbox')).toHaveCount(1);
      await dialog.getByRole('checkbox', { name: /Stop running tasks too/ }).check();
      const body = nextBulk(page);
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      const sent = await body;
      expect(sent).toMatchObject({ action: 'delete', stop: true });
      expect(sent.ids).toHaveLength(count);
      expect(sent.ids).toContain(id);
      await expect(toast(page)).toHaveText(`Deleted ${count} thread${count === 1 ? '' : 's'}.`);
      await expect(section(page, /^Archived/)).toHaveCount(0);
      expect((await threadOf(page, id)).status()).toBe(404);
    });

    test("a group header deletes just the group's threads, skipping a running one, then archives it", async ({ page }) => {
      await page.goto('/');
      await machinesOnline(page);
      const group = `Bulk group ${size.name} ${Date.now()}`;
      const one = await made(page, `${group} one`);
      const two = await made(page, `${group} two`);
      const other = await made(page, `Not in ${group}`);
      for (const id of [one, two]) await page.request.patch(`/api/threads/${id}`, { data: { group } });
      const held = await heldTask(page, two);
      try {
        await page.reload();
        const header = section(page, new RegExp(`^${esc(group)}`));
        let menu = await headerMenu(page, header, size.touch, 'Group actions');
        const items = await menu.getByRole('menuitem').allTextContents();
        expect(items.filter(i => !i.startsWith('Move '))).toEqual(['Rename group…', 'Delete group', 'Archive group', 'Delete threads in group…']);
        await menu.getByRole('menuitem', { name: 'Delete threads in group…' }).click();
        const dialog = page.getByRole('alertdialog', { name: `Delete 2 threads in “${group}”?` });
        await expect(dialog).toBeVisible();
        let body = nextBulk(page);
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        let sent = await body;
        expect(sent).toEqual({ action: 'delete', ids: expect.arrayContaining([one, two]) });
        expect(sent.ids).toHaveLength(2);
        expect(sent.ids).not.toContain(other);
        await expect(toast(page)).toHaveText('Deleted 1 thread. Skipped 1: 1 still running. Tick “Stop running tasks too” to delete those.');
        await expect(row(page, `${group} one`)).toHaveCount(0);
        expect((await threadOf(page, one)).status()).toBe(404);
        expect((await threadOf(page, other)).status()).toBe(200);

        // Archiving a group of 10 or fewer goes without asking, and doesn't stop the running task.
        menu = await headerMenu(page, header, size.touch, 'Group actions');
        body = nextBulk(page);
        await menu.getByRole('menuitem', { name: 'Archive group' }).click();
        sent = await body;
        expect(sent).toEqual({ action: 'archive', ids: [two] });
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        await expect(toast(page)).toHaveText('Archived 1 thread.');
        expect(typeof await archivedAt(page, two)).toBe('string');
      } finally {
        held.release();
      }
    });

    test('delete all threads needs the count typed in; Cancel and Esc change nothing; Stop running tasks deletes busy ones', async ({ page }) => {
      await page.goto('/');
      await machinesOnline(page);
      const busy = await made(page, `Delete all busy ${size.name}`);
      const held = await heldTask(page, busy);
      try {
        await page.reload();
        await expect(row(page, `Delete all busy ${size.name}`)).toBeVisible();
        let menu = await listMenu(page, size.touch);
        await menu.getByRole('menuitem', { name: 'Delete all threads…' }).click();
        const dialog = page.getByRole('alertdialog', { name: /^Delete all \d+ threads?\?$/ });
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);

        menu = await listMenu(page, size.touch);
        await menu.getByRole('menuitem', { name: 'Delete all threads…' }).click();
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);

        menu = await listMenu(page, size.touch);
        await menu.getByRole('menuitem', { name: 'Delete all threads…' }).click();
        const count = await headingCount(dialog);
        const typed = dialog.getByRole('textbox', { name: `Type ${count} to confirm` });
        await expect(typed).toBeFocused();
        const confirm = dialog.getByRole('button', { name: 'Delete all' });
        await expect(confirm).toBeDisabled();
        await typed.fill(String(count + 1));
        await expect(confirm).toBeDisabled();
        await typed.fill(String(count));
        await expect(confirm).toBeEnabled();
        expect((await threadOf(page, busy)).status()).toBe(200);
        await dialog.getByRole('checkbox', { name: /Stop running tasks too/ }).check();
        const body = nextBulk(page);
        await confirm.click();
        const sent = await body;
        expect(sent).toMatchObject({ action: 'delete', stop: true });
        expect(sent.ids).toHaveLength(count);
        await expect(toast(page)).toHaveText(`Deleted ${count} thread${count === 1 ? '' : 's'}.`);
        await expect(page.getByText('No threads yet. Start one with +.')).toBeVisible();
        expect(await (await page.request.get('/api/threads')).json()).toEqual([]);
      } finally {
        held.release();
      }
    });
  });
}

test.describe('desktop only', () => {
  test.use({ viewport: { width: DESKTOP.width, height: DESKTOP.height } });

  test('archive all threads asks, with Include pinned changing the count; the palette offers it too', async ({ page }) => {
    await made(page, `Live for archive all ${Date.now()}`);
    const pinned = await made(page, `Pinned for archive all ${Date.now()}`);
    await page.request.patch(`/api/threads/${pinned}`, { data: { pinned: true } });
    await page.goto('/');
    await machinesOnline(page);
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('>archive all');
    await expect(palette.getByRole('option', { name: 'Archive all threads…' })).toBeVisible();
    await expect(palette.getByRole('option', { name: 'Archive all finished threads' })).toBeVisible();
    await palette.getByRole('option', { name: 'Archive all threads…' }).click();
    await expect(palette).toHaveCount(0);
    const dialog = page.getByRole('alertdialog', { name: /^Archive \d+ threads?\?$/ });
    await expect(dialog).toBeVisible();
    const before = await headingCount(dialog);
    await dialog.getByRole('checkbox', { name: /^Include pinned \(\d+\)$/ }).check();
    await expect(dialog.getByRole('heading')).not.toHaveText(`Archive ${before} thread${before === 1 ? '' : 's'}?`);
    const after = await headingCount(dialog);
    expect(after).toBeGreaterThan(before);
    await expect(dialog.getByRole('checkbox', { name: /Stop running/ })).toHaveCount(0);
    const body = nextBulk(page);
    await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
    const sent = await body;
    expect(sent.action).toBe('archive');
    expect(sent.ids).toHaveLength(after);
    expect(sent.ids).toContain(pinned);
    await expect(toast(page)).toHaveText(`Archived ${after} thread${after === 1 ? '' : 's'}.`);
    expect(typeof await archivedAt(page, pinned)).toBe('string');
  });

  test('unarchive all goes without asking', async ({ page }) => {
    const id = await made(page, `Unarchive all ${Date.now()}`);
    await page.request.patch(`/api/threads/${id}`, { data: { archived: true } });
    await page.goto('/');
    const menu = await listMenu(page, false);
    const body = nextBulk(page);
    await menu.getByRole('menuitem', { name: 'Unarchive all' }).click();
    const sent = await body;
    expect(sent.action).toBe('unarchive');
    expect(sent.ids).toContain(id);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(toast(page)).toHaveText(/^Unarchived \d+ threads?\.$/);
    await expect.poll(() => archivedAt(page, id)).toBeNull();
  });

  test('an error from the endpoint shows in an alert toast', async ({ page }) => {
    await made(page, `Bulk error ${Date.now()}`);
    // The only answer made in the page: the coordinator refuses only bodies the app never sends.
    await page.route('**/api/threads/bulk', route => route.fulfill({ status: 400, json: { error: { code: 'bad_request', message: 'Too many ids' } } }));
    await page.goto('/');
    const menu = await listMenu(page, false);
    await menu.getByRole('menuitem', { name: 'Delete all threads…' }).click();
    const dialog = page.getByRole('alertdialog', { name: /^Delete all/ });
    await dialog.getByRole('textbox').fill(String(await headingCount(dialog)));
    await dialog.getByRole('button', { name: 'Delete all' }).click();
    await expect(toast(page)).toHaveText('Too many ids');
    await expect(toast(page)).toHaveAttribute('role', 'alert');
  });
});
