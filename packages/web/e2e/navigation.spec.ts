import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 7, P7: the ways back. "‹ Threads" on the phone; Home at the top of the rail and the brand mark go to `/`, where
// Wide and Desktop show the Home slot (WP4's dashboard); the breadcrumb's machine and project filter the tree, shown as
// a chip that × clears; Esc on Wide and Desktop with nothing open goes Home.

const tree = (page: Page) => page.getByRole('tree', { name: 'Threads' });
const threadRow = (page: Page, title: string) => tree(page).getByRole('treeitem', { name: new RegExp(`^${title}`) });

/** One finger on the touch screen (CDP): start, move there in steps (each `wait` ms apart), lift. */
async function touches(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  let at = { x: 0, y: 0 };
  return {
    start: async (x: number, y: number) => {
      at = { x, y };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    },
    move: async (x: number, y: number, steps: number, wait = 16) => {
      const from = at;
      for (let i = 1; i <= steps; i++) {
        at = { x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] });
        await page.waitForTimeout(wait);
      }
    },
    end: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
  };
}

/** A thread with a finished pc task in "demo", and a thread with no tasks. */
async function seed(page: Page, name: string) {
  await machinesOnline(page);
  const empty = await newThread(page, `${name} empty`);
  const threadId = await newThread(page, `${name} busy`);
  const taskId = await directTask(page, threadId, `${name} task`);
  await taskState(page, taskId, 'idle');
  return { empty, threadId, taskId };
}

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('the workspace\'s back button reads "‹ Threads" and goes to the tree', async ({ page }) => {
    const id = await newThread(page, 'Back label');
    await page.goto(`/thread/${id}/router`);
    const back = page.getByRole('button', { name: 'Back to threads' });
    await expect(back).toHaveText('Threads');
    expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await back.tap();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(tree(page)).toBeVisible();
  });

  test('a swipe from the left edge drags the thread off over the tree, and goes back on release', async ({ page }) => {
    const id = await newThread(page, 'Swipe back');
    await page.goto('/');
    await threadRow(page, 'Swipe back').tap();
    await expect(page).toHaveURL(new RegExp(`/thread/${id}`));
    const router = page.locator('section.pane-router');
    await expect(router).toBeVisible();
    // The forward slide is over (touches during a view transition land on its pictures, not the page).
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.nav ?? null)).toBeNull();
    const swipe = await touches(page);
    await swipe.start(4, 400);
    await swipe.move(150, 404, 6);
    // Mid-drag: the tree is drawn underneath (not focusable) and the thread follows the finger.
    await expect(page.locator('.shell')).toHaveAttribute('data-swipe', 'drag');
    await expect(page.locator('section.pane-side.swipe-under')).toHaveAttribute('inert', '');
    expect(Math.round((await router.boundingBox())!.x)).toBe(146);
    await swipe.move(300, 408, 4);
    await swipe.end();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(tree(page)).toBeVisible();
    await expect(page.locator('.shell')).not.toHaveAttribute('data-swipe');
    await expect(page.locator('section.pane-side')).not.toHaveClass(/swipe-under/);
    expect((await page.locator('section.pane-side').boundingBox())!.x).toBe(0);
  });

  test('a short, slow swipe springs back and stays on the thread', async ({ page }) => {
    const id = await newThread(page, 'Swipe cancel');
    await page.goto(`/thread/${id}/router`);
    const router = page.locator('section.pane-router');
    await expect(router).toBeVisible();
    const swipe = await touches(page);
    await swipe.start(4, 400);
    await swipe.move(70, 402, 8, 40);
    await expect(page.locator('.shell')).toHaveAttribute('data-swipe', 'drag');
    await page.waitForTimeout(150);
    await swipe.end();
    await expect(page.locator('section.pane-side')).toHaveCount(0);
    await expect(page.locator('.shell')).not.toHaveAttribute('data-swipe');
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));
    expect((await router.boundingBox())!.x).toBe(0);
  });

  test('opening a thread slides forward, and Back slides back', async ({ page }) => {
    await newThread(page, 'Slide taps');
    await page.goto('/');
    await page.evaluate(() => {
      const w = window as unknown as { slides: string[] };
      w.slides = [];
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = ((cb: () => void) => { w.slides.push(document.documentElement.dataset.nav ?? ''); return start(cb); }) as typeof document.startViewTransition;
    });
    await threadRow(page, 'Slide taps').tap();
    await expect(page.locator('section.pane-router')).toBeVisible();
    await page.getByRole('button', { name: 'Back to threads' }).tap();
    await expect(tree(page)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { slides: string[] }).slides)).toEqual(['forward', 'back']);
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.nav ?? null)).toBeNull();
  });

  test("the breadcrumb's project goes back to the tree, filtered to that project; × clears it", async ({ page }) => {
    await page.goto('/');
    const { threadId, taskId } = await seed(page, 'Crumb phone');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await page.locator('.breadcrumb').getByRole('button', { name: 'demo' }).tap();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(page.locator('.tree-filter')).toContainText('pc › demo');
    await expect(threadRow(page, 'Crumb phone busy')).toBeVisible();
    await expect(threadRow(page, 'Crumb phone empty')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear the filter' }).tap();
    await expect(page.locator('.tree-filter')).toHaveCount(0);
    await expect(threadRow(page, 'Crumb phone empty')).toBeVisible();
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Home in the rail and the brand mark go to /, which shows the Home slot', async ({ page }) => {
    const id = await newThread(page, 'Home rail');
    await page.goto(`/thread/${id}/router`);
    const rail = page.getByRole('navigation', { name: 'Views' });
    await expect(rail.getByRole('button', { name: 'Home', exact: true })).not.toHaveAttribute('aria-current');
    await rail.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(page.locator('[data-slot="home"]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Home', exact: true })).toHaveAttribute('aria-current', 'page');

    await page.goto(`/thread/${id}/router`);
    await rail.getByRole('button', { name: 'Switchboard home' }).click();
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(page.locator('[data-slot="home"]')).toBeVisible();
  });

  test('Esc goes Home when nothing is open, but not from a text field, and a menu closes first', async ({ page }) => {
    const id = await newThread(page, 'Esc home');
    await page.goto(`/thread/${id}/router`);
    await page.getByRole('textbox', { name: 'Message' }).focus();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));

    await page.getByRole('button', { name: 'Thread actions' }).click();
    await expect(page.getByRole('menu', { name: 'Thread actions' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Thread actions' })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));

    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/:7795\/$/);
    await expect(page.locator('[data-slot="home"]')).toBeVisible();
  });

  test('Esc in the project picker closes the picker and never goes Home', async ({ page }) => {
    const id = await newThread(page, 'Esc picker');
    await page.goto(`/thread/${id}/router`);
    await machinesOnline(page);
    const chip = page.locator('section.pane-router').getByRole('button', { name: '@mac' });
    const picker = page.getByRole('dialog', { name: 'Project on the mac' });
    const here = new RegExp(`/thread/${id}/router$`);

    // Focus in the picker but not in its search field (a click on its search icon).
    await chip.click();
    await expect(picker).toBeVisible();
    await picker.locator('.qp-input svg').first().click();
    await expect(picker.getByRole('combobox')).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(page).toHaveURL(here);

    // Focus outside the picker altogether: Esc still does not leave the thread while it is open.
    await chip.click();
    await expect(picker).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(here);
    await expect(picker).toBeVisible();
    await picker.getByRole('combobox').focus();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(page).toHaveURL(here);
  });

  test("the breadcrumb's machine filters the tree in the sidebar; × clears it", async ({ page }) => {
    await page.goto('/');
    const { threadId, taskId } = await seed(page, 'Crumb desk');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await expect(threadRow(page, 'Crumb desk empty')).toBeVisible();
    await page.locator('.breadcrumb').getByRole('button', { name: 'pc' }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await expect(page.locator('.sidebar .tree-filter')).toContainText('pc');
    await expect(threadRow(page, 'Crumb desk busy')).toBeVisible();
    await expect(threadRow(page, 'Crumb desk empty')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear the filter' }).click();
    await expect(threadRow(page, 'Crumb desk empty')).toBeVisible();
  });
});

test.describe('Duo open (Wide)', () => {
  test.use({ viewport: { width: 951, height: 620 }, hasTouch: true, isMobile: true });

  test('/ shows the Home slot beside the tree, and the breadcrumb opens the drawer with the filter', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-slot="home"]')).toBeVisible();
    const { threadId, taskId } = await seed(page, 'Crumb wide');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await page.locator('.breadcrumb').getByRole('button', { name: 'demo' }).tap();
    const drawer = page.locator('section.drawer');
    await expect(drawer).toHaveClass(/open/);
    await expect(drawer.locator('.tree-filter')).toContainText('pc › demo');
    await expect(drawer.getByRole('treeitem', { name: /^Crumb wide empty/ })).toHaveCount(0);
  });
});
