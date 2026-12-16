import { expect, test, type Page } from '@playwright/test';
import { machinesOnline, newThread, taskState } from './helpers.ts';

// The sidebar's Usage view follows the machine being worked on (usageBars.ts activeMachine, activePane.ts): the visible
// task's, even with the Router focused, or with only the Router visible, the thread's router. A machine with no reading
// says so, a window whose reset time has passed shows as reset (not its old percentage), and every chat message shows
// when it was sent.

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 812 };

/** A task on a machine, through the thread's composer endpoint (`@mac/ios …` or `@pc …`), once its turn is done. */
async function machineTask(page: Page, threadId: string, text: string): Promise<string> {
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text } });
  expect(res.ok()).toBe(true);
  const id = ((await res.json()) as { task: { id: string } }).task.id;
  await taskState(page, id, 'idle');
  return id;
}

/** A thread whose router ran (on the mac, the e2e router machine), with a pc task and a mac task, each read once. */
async function mixedThread(page: Page, title: string): Promise<{ threadId: string; pcTask: string; macTask: string }> {
  const threadId = await newThread(page, title);
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text: 'hello router' } });
  expect(res.ok()).toBe(true);
  await expect.poll(async () => ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { thread: { routerState: string } }).thread.routerState,
    { timeout: 30_000 }).toBe('idle');
  const pcTask = await machineTask(page, threadId, '@pc usage pc');
  const macTask = await machineTask(page, threadId, '@mac/ios usage mac');
  return { threadId, pcTask, macTask };
}

const usageView = (page: Page) => page.locator('[data-view="usage"] .usage-view');

test.describe('desktop', () => {
  test.use({ viewport: DESKTOP });

  test('Usage shows the visible task\'s machine, even with the Router focused; with only the Router, the router\'s', async ({ page }) => {
    const { threadId, pcTask, macTask } = await mixedThread(page, `Usage follows ${Date.now()}`);
    // The mac router beside the pc task: the pc, whichever pane has focus.
    await page.goto(`/thread/${threadId}/${pcTask}`);
    await machinesOnline(page);
    await expect(usageView(page)).toHaveAttribute('data-machine', 'pc');
    await page.locator('section.pane-router .composer-input').click();
    await expect(usageView(page)).toHaveAttribute('data-machine', 'pc');
    await expect(page.locator('[data-view="usage"] .usage-machine')).toHaveText('pc');
    await page.goto(`/thread/${threadId}/router`);
    await expect(usageView(page)).toHaveAttribute('data-machine', 'pc');
    // The task group showing the mac task: the mac.
    await page.goto(`/thread/${threadId}/${macTask}`);
    await page.locator('section.pane-router .composer-input').click();
    await expect(usageView(page)).toHaveAttribute('data-machine', 'mac');
    // Only the Router (a thread with no task yet): the router's machine, the mac.
    const lone = await newThread(page, `Usage router only ${Date.now()}`);
    expect((await page.request.post(`/api/threads/${lone}/messages`, { data: { text: 'hello router' } })).ok()).toBe(true);
    await page.goto(`/thread/${lone}/router`);
    await expect(usageView(page)).toHaveAttribute('data-machine', 'mac');
  });

  test.describe('without the service worker', () => {
    // page.route does not see requests the service worker answers.
    test.use({ serviceWorkers: 'block' });
    test('a machine with no reading yet says so, instead of showing another machine\'s', async ({ page }) => {
      const { threadId, macTask } = await mixedThread(page, `Usage none ${Date.now()}`);
      // Only the pc has a reading, as far as this page knows.
      const real = (await (await page.request.get('/api/usage')).json()) as { machine: string | null }[];
      await page.route('**/api/usage', route => route.fulfill({ json: real.filter(u => u.machine === 'pc') }));
      await page.goto(`/thread/${threadId}/${macTask}`);
      await machinesOnline(page);
      await page.locator('section.pane-task .composer-input').click();
      await expect(usageView(page)).toHaveAttribute('data-machine', 'mac');
      await expect(usageView(page)).toContainText('No reading for the mac yet');
      await expect(usageView(page).getByRole('progressbar')).toHaveCount(0);
    });

  });

  test('once a window\'s reset time passes, its bar shows it reset, not the old percentage', async ({ page }) => {
    const { threadId, pcTask } = await mixedThread(page, `Usage reset ${Date.now()}`);
    await page.clock.install();
    await page.goto(`/thread/${threadId}/${pcTask}`);
    await machinesOnline(page);
    await page.locator('section.pane-task .composer-input').click();
    const session = usageView(page).locator('.ubar[data-limit="five_hour"]');
    const weekly = usageView(page).locator('.ubar[data-limit="seven_day"]');
    await expect(session.locator('.ubar-pct')).toHaveText('17%');
    // The fake Claude's 5-hour window resets an hour after the reading, the weekly one days later.
    await page.clock.fastForward('02:00:00');
    await expect(session.locator('.ubar-pct')).toHaveText('Reset');
    await expect(session.locator('.ubar-reset')).toContainText('no new reading yet');
    await expect(session.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
    await expect(weekly.locator('.ubar-pct')).toHaveText('64%');
  });

  test('every message shows when it was sent: the full date and time on hover, and in place on a click', async ({ page }) => {
    const { threadId, pcTask } = await mixedThread(page, `Times ${Date.now()}`);
    await page.goto(`/thread/${threadId}/router`);
    await machinesOnline(page);
    const router = page.locator('section.pane-router');
    for (const msg of [router.locator('.msg-user').first(), router.locator('.msg-router').first()]) {
      const time = msg.locator('.msg-time');
      await expect(time.locator('time')).toHaveText(/^\d{1,2}:\d{2}\s?(am|pm)$/i);
      await expect(time).toHaveAccessibleName(/^Sent \d{1,2}:\d{2}/i);
      await expect(time).toHaveAttribute('title', new RegExp(String(new Date().getFullYear())));
    }
    await page.goto(`/thread/${threadId}/${pcTask}`);
    const task = page.locator('section.pane-task');
    const time = task.locator('.msg-assistant .msg-time').first();
    await expect(time).toBeVisible();
    const title = (await time.getAttribute('title'))!;
    await time.click();
    await expect(time.locator('time')).toHaveText(title);
    await time.click();
    await expect(time.locator('time')).not.toHaveText(title);
  });
});

test.describe('phone', () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test('the status bar\'s usage follows the open task\'s machine, and a tap shows a message\'s full time', async ({ page }) => {
    const { threadId, pcTask, macTask } = await mixedThread(page, `Usage phone ${Date.now()}`);
    await page.goto(`/thread/${threadId}/${macTask}`);
    await machinesOnline(page);
    const usage = page.locator('.statusbar .sb-usage');
    await expect(usage).toHaveAttribute('aria-label', /on mac/);
    await page.goto(`/thread/${threadId}/${pcTask}`);
    await expect(usage).toHaveAttribute('aria-label', /on pc/);
    const time = page.locator('section.pane-task .msg-user .msg-time').first();
    const title = (await time.getAttribute('title'))!;
    await time.tap();
    await expect(time.locator('time')).toHaveText(title);
  });
});
