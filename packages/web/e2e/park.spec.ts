import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { newThread } from './helpers.ts';

// Issue #11: a thread's work status (Active, Parked, Done), set in the thread's Status menu. Parking asks for the next
// step and an optional day to look again; the tree marks the thread, and the Router tab shows the note with Resume and
// Edit note.

test.use({ viewport: { width: 1440, height: 900 } });

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
const row = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${esc(title)}`) });
const thread = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/threads/${id}`)).json()) as { thread: Record<string, unknown> }).thread;
/** The thread's Status submenu, from its row's right-click menu. */
const statusMenu = async (page: Page, title: string) => {
  await row(page, title).click({ button: 'right' });
  await page.getByRole('menu', { name: 'Thread actions' }).getByRole('menuitem', { name: /^Status/ }).click();
  const sub = page.getByRole('menu', { name: 'Status' });
  await expect(sub).toBeVisible();
  return sub;
};
/** A day from today, as the app writes it (the browser's own calendar day). */
const dayFromNow = (page: Page, days: number) => page.evaluate(n => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}, days);

test('parks a thread with its next step and a day, shows the note, edits it and resumes', async ({ page }) => {
  const id = await newThread(page, 'Park quote');
  await page.goto(`/thread/${id}/router`);
  const banner = page.locator('.work-banner');
  await expect(banner).toHaveCount(0);

  let sub = await statusMenu(page, 'Park quote');
  await expect(sub.getByRole('menuitemradio', { name: 'Active' })).toHaveAttribute('aria-checked', 'true');
  await sub.getByRole('menuitemradio', { name: 'Parked…' }).click();

  // Parking needs the next step; the day is optional.
  const dialog = page.getByRole('dialog', { name: 'Park this thread' });
  const step = dialog.getByRole('textbox', { name: 'Next step' });
  await expect(step).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Park' })).toBeDisabled();
  await step.fill('Send the quote to the client');
  await dialog.getByRole('button', { name: 'In a week' }).click();
  const week = await dayFromNow(page, 7);
  await expect(dialog.getByLabel(/Look at it again on/)).toHaveValue(week);
  await dialog.getByRole('button', { name: 'Park' }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(() => thread(page, id)).toMatchObject({ workStatus: 'parked', nextStep: 'Send the quote to the client', reviewOn: week });
  await expect(row(page, 'Park quote').locator('.tree-work')).toContainText('Parked');
  await expect(banner).toContainText('Parked');
  await expect(banner).toContainText('Look again');
  await expect(banner).toContainText('Next step: Send the quote to the client');
  expect((await new AxeBuilder({ page }).include('.work-banner').include('.tree-thread.work-parked').analyze()).violations).toEqual([]);

  // Edit note: the dialog starts with what the thread has; the day can go.
  await banner.getByRole('button', { name: 'Edit note' }).click();
  const edit = page.getByRole('dialog', { name: 'Parking note' });
  await expect(edit.getByRole('textbox', { name: 'Next step' })).toHaveValue('Send the quote to the client');
  await edit.getByRole('textbox', { name: 'Next step' }).fill('Ring the client first');
  await edit.getByRole('button', { name: 'No date' }).click();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(banner).toContainText('Next step: Ring the client first');
  await expect(banner).not.toContainText('Look again');
  await expect.poll(() => thread(page, id)).toMatchObject({ workStatus: 'parked', nextStep: 'Ring the client first', reviewOn: null });

  // Parked is kept after a reload, and the menu shows it.
  await page.reload();
  await expect(banner).toContainText('Next step: Ring the client first');
  sub = await statusMenu(page, 'Park quote');
  await expect(sub.getByRole('menuitemradio', { name: 'Parked: edit note…' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Resume: active again, and the note goes.
  await banner.getByRole('button', { name: 'Resume' }).click();
  await expect(banner).toHaveCount(0);
  await expect(row(page, 'Park quote').locator('.tree-work')).toHaveCount(0);
  await expect.poll(() => thread(page, id)).toMatchObject({ workStatus: 'active', nextStep: null, reviewOn: null });
});

test('a parked thread whose day has come is marked Due', async ({ page }) => {
  const id = await newThread(page, 'Park due');
  await page.goto('/');
  const res = await page.request.patch(`/api/threads/${id}`, { data: { workStatus: 'parked', nextStep: 'Check the figures', reviewOn: await dayFromNow(page, -1) } });
  expect(res.ok()).toBe(true);
  await expect(row(page, 'Park due').locator('.tree-work')).toContainText('Due');
  await page.goto(`/thread/${id}/router`);
  await expect(page.locator('.work-banner.due')).toContainText('Was due yesterday');
  expect((await new AxeBuilder({ page }).include('.work-banner').include('.tree-thread.work-due').analyze()).violations).toEqual([]);
});

test('marks a thread done and reopens it', async ({ page }) => {
  const id = await newThread(page, 'Park finished');
  await page.goto(`/thread/${id}/router`);
  const sub = await statusMenu(page, 'Park finished');
  await sub.getByRole('menuitemradio', { name: 'Done' }).click();
  await expect(row(page, 'Park finished').locator('.tree-work')).toContainText('Done');
  await expect.poll(() => thread(page, id)).toMatchObject({ workStatus: 'done' });
  const banner = page.locator('.work-banner');
  await expect(banner).toContainText('Done');
  await banner.getByRole('button', { name: 'Reopen' }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => thread(page, id)).toMatchObject({ workStatus: 'active' });
});
