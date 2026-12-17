import { expect, test, type Locator, type Page } from '@playwright/test';
import { newThread } from './helpers.ts';

// Custom groups, manual order and pins in the tree, kept on the coordinator: a group made from the Group by menu, its
// place among the groups, threads moved up and down (menu) or dragged by their grip, pinned threads above the groups,
// and a deleted group leaving its threads in the list.

test.use({ viewport: { width: 1440, height: 900 } });

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
const row = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${esc(title)}`) });
const section = (page: Page, label: RegExp) => tree(page).locator('.tree-section').filter({ hasText: label });
const titles = async (page: Page, prefix: string) =>
  (await tree(page).locator('.tree-thread .tree-title').allTextContents()).filter(t => t.startsWith(prefix));
const groups = async (page: Page) => ((await (await page.request.get('/api/thread-groups')).json()) as { name: string }[]).map(g => g.name);
const info = async (page: Page, id: string) => ((await (await page.request.get(`/api/threads/${id}`)).json()) as { thread: Record<string, unknown> }).thread;

async function menuOf(page: Page, title: string) {
  await row(page, title).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Thread actions' });
  await expect(menu).toBeVisible();
  return menu;
}

test('moves threads up and down from the menu, and the order survives a reload', async ({ page }) => {
  const a = await newThread(page, 'Mv A');
  await newThread(page, 'Mv B');
  await newThread(page, 'Mv C');
  await page.goto('/');
  await expect.poll(() => titles(page, 'Mv ')).toEqual(['Mv C', 'Mv B', 'Mv A']);
  await (await menuOf(page, 'Mv A')).getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(() => titles(page, 'Mv ')).toEqual(['Mv C', 'Mv A', 'Mv B']);
  await expect.poll(async () => typeof (await info(page, a)).position).toBe('number');
  await page.reload();
  await expect.poll(() => titles(page, 'Mv ')).toEqual(['Mv C', 'Mv A', 'Mv B']);
  await (await menuOf(page, 'Mv C')).getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(() => titles(page, 'Mv ')).toEqual(['Mv A', 'Mv C', 'Mv B']);
  // A new thread has no place yet: it comes first, newest first.
  await newThread(page, 'Mv D');
  await expect.poll(() => titles(page, 'Mv ')).toEqual(['Mv D', 'Mv A', 'Mv C', 'Mv B']);
});

test('drags a thread by its grip to a new place', async ({ page }) => {
  await newThread(page, 'Dr A');
  await newThread(page, 'Dr B');
  await newThread(page, 'Dr C');
  await page.goto('/');
  await expect.poll(() => titles(page, 'Dr ')).toEqual(['Dr C', 'Dr B', 'Dr A']);
  const grip = row(page, 'Dr A').locator('.tree-grip');
  const from = (await grip.boundingBox())!;
  const target = (await row(page, 'Dr C').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, target.y + 2, { steps: 8 });
  await expect(tree(page).locator('.reorder-before')).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(() => titles(page, 'Dr ')).toEqual(['Dr A', 'Dr C', 'Dr B']);
  // Dragging never opened the thread.
  await expect(page).not.toHaveURL(/\/thread\//);
  await page.reload();
  await expect.poll(() => titles(page, 'Dr ')).toEqual(['Dr A', 'Dr C', 'Dr B']);
});

test('groups: made, ordered, filled, and deleted without deleting their threads; pinned threads stay above them', async ({ page }) => {
  const one = await newThread(page, 'Gx one');
  const two = await newThread(page, 'Gx two');
  await page.goto('/');
  for (const name of ['Gx first', 'Gx second']) {
    await page.getByRole('button', { name: 'Group by' }).first().click();
    await page.getByRole('menuitem', { name: 'New group…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New group' });
    await dialog.getByRole('textbox', { name: 'Group name' }).fill(name);
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(section(page, new RegExp(`^${name}`))).toBeVisible();
  }
  // Empty groups are shown, in the order they were made.
  expect((await groups(page)).filter(g => g.startsWith('Gx '))).toEqual(['Gx first', 'Gx second']);
  await section(page, /^Gx second/).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Group actions' }).getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(async () => (await groups(page)).filter(g => g.startsWith('Gx '))).toEqual(['Gx second', 'Gx first']);
  await page.reload();
  await expect.poll(() => tree(page).locator('.tree-section .tree-title').allTextContents().then(t => t.filter(x => x.startsWith('Gx ')))).toEqual(['Gx second', 'Gx first']);

  // Put threads in a group (the API; the menu path is threads.spec), pin one: pinned is above every group.
  await page.request.patch(`/api/threads/${one}`, { data: { group: 'Gx second' } });
  await page.request.patch(`/api/threads/${two}`, { data: { group: 'Gx second', pinned: true } });
  await expect(section(page, /^Pinned/)).toBeVisible();
  const kids = await tree(page).locator('.tree-section .tree-title').allTextContents();
  expect(kids.findIndex(t => t.startsWith('Pinned'))).toBeLessThan(kids.findIndex(t => t.startsWith('Gx second')));
  await expect(row(page, 'Gx two')).toHaveAttribute('aria-level', '2');
  await (await menuOf(page, 'Gx two')).getByRole('menuitem', { name: 'Unpin' }).click();
  await expect.poll(async () => (await info(page, two)).pinned).toBe(false);

  // Deleting the group keeps its threads, ungrouped.
  await section(page, /^Gx second/).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Group actions' }).getByRole('menuitem', { name: 'Delete group', exact: true }).click();
  await expect(section(page, /^Gx second/)).toHaveCount(0);
  await expect(row(page, 'Gx one')).toHaveAttribute('aria-level', '1');
  await expect(row(page, 'Gx two')).toHaveAttribute('aria-level', '1');
  expect((await info(page, one)).group).toBeNull();
  expect(await groups(page)).not.toContain('Gx second');
  // The other group would otherwise show in other specs' menus (and take the focus in their Move to group submenu).
  await page.request.post('/api/thread-groups/delete', { data: { name: 'Gx first' } });
});

/** Drags `title`'s row (by its grip, or with the mouse from the row's title) to the middle of `to`. */
async function dragTo(page: Page, title: string, to: Locator, by: 'grip' | 'row' = 'grip') {
  const handle = by === 'grip' ? row(page, title).locator('.tree-grip') : row(page, title).locator('.tree-title');
  await handle.scrollIntoViewIfNeeded();
  const from = (await handle.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 12, { steps: 3 });
  const t = (await to.boundingBox())!;
  expect(t.y, 'the drop target is on screen').toBeLessThan(page.viewportSize()!.height);
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 10 });
  await expect(tree(page).locator('.reorder-dragging')).toHaveCount(1);
  await page.mouse.up();
}

test('drags a thread into Pinned and a group, and back out, with the grip or the mouse on the row', async ({ page }) => {
  // Other specs leave threads behind: a tall window keeps the rows, the group and the drop place on screen together.
  await page.setViewportSize({ width: 1440, height: 4000 });
  const a = await newThread(page, 'Dd A');
  const b = await newThread(page, 'Dd B');
  await page.request.post('/api/thread-groups/create', { data: { name: 'Dd folder' } });
  try {
    await page.goto('/');
    await expect(section(page, /Dd folder/)).toBeVisible();

    // Nothing is pinned yet: the drag shows a Pin place at the bottom of the list.
    const handle = (await row(page, 'Dd A').locator('.tree-grip').boundingBox())!;
    await page.mouse.move(handle.x + 8, handle.y + 8);
    await page.mouse.down();
    await page.mouse.move(handle.x + 8, handle.y + 30, { steps: 3 });
    const pinPlace = page.locator('.drop-place[data-drop-section="pinned"]');
    await expect(pinPlace).toBeVisible();
    const pb = (await pinPlace.boundingBox())!;
    await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2, { steps: 10 });
    await expect(pinPlace).toHaveClass(/drop-target/);
    await page.mouse.up();
    await expect.poll(async () => (await info(page, a)).pinned).toBe(true);
    await expect(section(page, /^Pinned/)).toBeVisible();
    await expect(page).not.toHaveURL(/\/thread\//);

    // Into the group (grip), then out again (onto the ungrouped threads; the labelled No group place is tested below).
    await dragTo(page, 'Dd A', section(page, /Dd folder/));
    await expect.poll(async () => { const t = await info(page, a); return [t.group, t.pinned]; }).toEqual(['Dd folder', false]);
    // The mouse, on the row itself.
    await dragTo(page, 'Dd B', section(page, /Dd folder/), 'row');
    await expect.poll(async () => (await info(page, b)).group).toBe('Dd folder');
    await expect(page).not.toHaveURL(/\/thread\//);
    await dragTo(page, 'Dd B', row(page, 'Dd A'));
    await expect.poll(() => titles(page, 'Dd ')).toEqual(expect.arrayContaining(['Dd A', 'Dd B']));
    // A plain click on a row still opens it.
    await row(page, 'Dd B').locator('.tree-title').click();
    await expect(page).toHaveURL(/\/thread\//);
  } finally {
    // Other specs share this server: leave no group behind (it would show up in their menus).
    await page.request.post('/api/thread-groups/delete', { data: { name: 'Dd folder' } });
  }
});

/** Starts dragging `title` by its grip (mouse, or one finger through CDP) and answers move and release. */
async function startDrag(page: Page, title: string, by: 'mouse' | 'touch') {
  const grip = row(page, title).locator('.tree-grip');
  await grip.scrollIntoViewIfNeeded();
  const g = (await grip.boundingBox())!;
  let at = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
  const cdp = by === 'touch' ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  else { await page.mouse.move(at.x, at.y); await page.mouse.down(); }
  const move = async (x: number, y: number) => {
    const from = at;
    for (let i = 1; i <= 10; i++) {
      at = { x: from.x + ((x - from.x) * i) / 10, y: from.y + ((y - from.y) * i) / 10 };
      if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] });
      else await page.mouse.move(at.x, at.y);
      await page.waitForTimeout(16);
    }
  };
  await move(at.x, at.y + 12);
  return {
    move,
    release: () => (cdp ? cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) : page.mouse.up()),
  };
}

for (const [name, by, viewport] of [
  ['desktop, mouse', 'mouse', { width: 1440, height: 900 }],
  ['phone, touch', 'touch', { width: 375, height: 812 }],
] as const) {
  test.describe(name, () => {
  test.use({ viewport, hasTouch: by === 'touch', isMobile: by === 'touch' });
  test(`a labelled No group place is there while dragging even when other threads are ungrouped, and the move persists (${name})`, async ({ page }) => {
    const folder = `Ng folder ${by}`;
    const moved = await newThread(page, `Ng moved ${by}`);
    await newThread(page, `Ng loose ${by}`); // at least one thread already in no group
    await page.request.post('/api/thread-groups/create', { data: { name: folder } });
    try {
      await page.request.patch(`/api/threads/${moved}`, { data: { group: folder } });
      await page.goto('/');
      await expect(section(page, new RegExp(folder))).toBeVisible();
      await expect(row(page, `Ng loose ${by}`)).toBeVisible();

      const drag = await startDrag(page, `Ng moved ${by}`, by);
      const place = page.locator('.drop-place[data-drop-section="loose"]');
      await expect(place).toHaveText('No group');
      const p = (await place.boundingBox())!;
      await drag.move(p.x + p.width / 2, p.y + p.height / 2);
      await expect(place).toHaveClass(/drop-target/);
      // Over a drop place no line shows (the thread is not going to land inside its group).
      await expect(tree(page).locator('.reorder-before, .reorder-after')).toHaveCount(0);
      await drag.release();
      await expect.poll(async () => (await info(page, moved)).group).toBeNull();

      await page.reload();
      await expect(row(page, `Ng moved ${by}`)).toBeVisible();
      expect((await info(page, moved)).group).toBeNull();
      // Its group, now empty, no longer holds it.
      await expect(section(page, new RegExp(folder)).locator('xpath=..').getByRole('treeitem', { name: /^Ng moved/ })).toHaveCount(0);
    } finally {
      await page.request.post('/api/thread-groups/delete', { data: { name: folder } });
    }
  });
  });
}
