import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState, expandInTree, wholeRows } from './helpers.ts';

// Plan 8, S2 to S4: the slash command menu in both composers, Switchboard's own commands, and Claude's commands sent as
// typed. The list comes from the coordinator (GET /api/tasks/:id/commands), which has it from the fake Claude's init and
// commands_changed: superpowers:brainstorming, review-pr <pr-number>, compact, context, usage, config, and color,
// __remote-workflow and agents (hidden). The fake Claude answers /context (markdown), /cost, /usage and /compact (with the coordinator's
// "Compacting…" and "Compacted" notices); anything else it echoes.

const PHONE = { name: 'phone', width: 375, height: 812, touch: true } as const;
const DESKTOP = { name: 'desktop', width: 1440, height: 900, touch: false } as const;

// The threads these tests make are deleted afterwards, so the specs after this one see the tree they expect.
const created: string[] = [];
async function made(page: Page, title: string): Promise<string> {
  const id = await newThread(page, title);
  created.push(id);
  return id;
}
test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) await request.delete(`/api/threads/${id}?stop=1`);
});

/** Waits for the next request to a path (and method) and answers its JSON body. */
function nextBody(page: Page, method: string, path: RegExp): Promise<unknown> {
  return page.waitForRequest(r => r.method() === method && path.test(new URL(r.url()).pathname)).then(r => JSON.parse(r.postData() ?? 'null'));
}

const box = (page: Page, pane: 'task' | 'router') => page.locator(`section.pane-${pane} textarea.composer-input`);
const menu = (page: Page) => page.getByRole('listbox', { name: 'Commands' });
const optionNames = async (page: Page) => (await menu(page).getByRole('option').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.name)));
const selected = (page: Page) => menu(page).locator('[role="option"][aria-selected="true"]');

/** Sends what is in the box: Enter with a keyboard, the Send button on touch. */
async function send(page: Page, pane: 'task' | 'router', touch: boolean): Promise<void> {
  if (touch) await page.locator(`section.pane-${pane}`).getByRole('button', { name: 'Send' }).click();
  else await box(page, pane).press('Enter');
}

async function idleTask(page: Page, title: string, first = `hello ${title}`): Promise<{ threadId: string; taskId: string }> {
  const threadId = await made(page, title);
  const taskId = await directTask(page, threadId, first);
  await taskState(page, taskId, 'idle');
  return { threadId, taskId };
}

for (const size of [PHONE, DESKTOP]) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test("typing / opens the grouped menu with the task's commands; it filters, the arrows move, Tab completes, Esc closes, a click picks", async ({ page }) => {
      const { threadId, taskId } = await idleTask(page, `Slash menu ${size.name}`);
      await expandInTree(page, threadId);
      await page.goto(`/thread/${threadId}/${taskId}`);
      const input = box(page, 'task');
      await expect(menu(page)).toHaveCount(0);

      await input.fill('/');
      await expect(menu(page)).toBeVisible();
      await expect(menu(page).locator('.qp-group-label')).toHaveText(['Switchboard', 'Claude', 'Skills and commands']);
      const names = await optionNames(page);
      expect(names.slice(0, 8)).toEqual(['model', 'effort', 'mode', 'stop', 'new', 'rename', 'archive', 'help']);
      expect(names.slice(8)).toEqual(['compact', 'config', 'context', 'usage', 'review-pr', 'superpowers:brainstorming']);
      // Terminal-only, internal and removed built-ins are hidden.
      for (const hidden of ['color', '__remote-workflow', 'agents']) expect(names).not.toContain(hidden);
      // The box is the menu's combobox while it is open, the first row highlighted.
      await expect(input).toHaveAttribute('role', 'combobox');
      await expect(input).toHaveAttribute('aria-expanded', 'true');
      const first = menu(page).getByRole('option').first();
      await expect(first).toHaveAttribute('aria-selected', 'true');
      await expect(input).toHaveAttribute('aria-activedescendant', (await first.getAttribute('id'))!);
      if (size.touch) expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(menu(page).getByRole('option', { name: /^\/review-pr <pr-number> Review a pull request \(project\)$/ })).toBeVisible();
      // Above the composer.
      const menuBox = (await menu(page).boundingBox())!;
      const inputBox = (await input.boundingBox())!;
      expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(inputBox.y);

      // Filtering: by name, and by description.
      await input.fill('/comp');
      await expect(selected(page)).toHaveAttribute('data-name', 'compact');
      await input.fill('/pull');
      expect(await optionNames(page)).toEqual(['review-pr']);
      await input.fill('/zzzz');
      await expect(menu(page)).toHaveCount(0);
      await expect(input).not.toHaveAttribute('role', 'combobox');

      // Arrows move; Tab completes `/name `, which closes the menu. "/con": /help matches by its description ("List
      // every command") and stays first in its group, but the highlight starts on the best match, /config (a tie with
      // /context, broken by name).
      await input.fill('/con');
      await expect(selected(page)).toHaveAttribute('data-name', 'config');
      const at = await menu(page).getByRole('option').evaluateAll(els => els.findIndex(e => e.getAttribute('aria-selected') === 'true'));
      await input.press('ArrowUp');
      await expect(menu(page).getByRole('option').nth(at - 1)).toHaveAttribute('aria-selected', 'true');
      await input.press('ArrowDown');
      await expect(selected(page)).toHaveAttribute('data-name', 'config');
      await input.press('Tab');
      await expect(input).toHaveValue('/config ');
      await expect(input).toBeFocused();
      await expect(menu(page)).toHaveCount(0);

      // Esc closes it and keeps the text.
      await input.fill('/');
      await expect(menu(page)).toBeVisible();
      await input.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await expect(input).toHaveValue('/');
      await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));

      // A click picks, and the focus stays in the box.
      await input.fill('/brain');
      await menu(page).getByRole('option', { name: /superpowers:brainstorming/ }).click();
      await expect(input).toHaveValue('/superpowers:brainstorming ');
      await expect(input).toBeFocused();
      await input.fill('');
    });

    test('a Claude command is sent as typed and its answer renders; /compact shows the coordinator’s notices once each', async ({ page }) => {
      const { threadId, taskId } = await idleTask(page, `Slash send ${size.name}`);
      await page.goto(`/thread/${threadId}/${taskId}`);
      const task = page.locator('section.pane-task');
      const input = box(page, 'task');
      await input.fill('/cont');
      // The task's list comes from the coordinator: the menu opens once it has arrived.
      await expect(selected(page)).toHaveAttribute('data-name', 'context');
      await input.press(size.touch ? 'Tab' : 'Enter');
      await expect(input).toHaveValue('/context ');
      const body = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/messages$`));
      await send(page, 'task', size.touch);
      expect(await body).toEqual({ text: '/context' });
      await expect(input).toHaveValue('');
      await expect(task.locator('.msg-user .msg-text').filter({ hasText: /^\/context$/ })).toBeVisible();
      // /context's answer is markdown: a heading and a table.
      const answer = task.locator('.msg-assistant').filter({ hasText: 'Context Usage' });
      await expect(answer.getByRole('heading', { name: 'Context Usage' })).toBeVisible();
      await expect(answer.getByRole('table')).toBeVisible();
      await taskState(page, taskId, 'idle');

      // With the menu open Enter completes /compact (it takes instructions); the second Enter sends.
      await input.fill('/compact');
      await send(page, 'task', size.touch);
      if (!size.touch) {
        await expect(input).toHaveValue('/compact ');
        await send(page, 'task', size.touch);
      }
      await expect(task.locator('.status-line').filter({ hasText: /^Compacted$/ })).toHaveCount(1);
      await expect(task.locator('.status-line').filter({ hasText: /^Compacting…$/ })).toHaveCount(1);
      await expect(task.locator('.msg-assistant').filter({ hasText: 'Compacted. The conversation so far is summarised in context.' })).toBeVisible();
      await taskState(page, taskId, 'idle');
      // Shown once: no "Compacting" working line and no "Compacted" turn line of the app's own.
      await expect(task.getByText(/Compacting/)).toHaveCount(1);
      await expect(task.locator('.turn-line').filter({ hasText: 'Compacted' })).toHaveCount(0);
    });

    test('/model and /effort set the task; a bad argument is an error and nothing is sent', async ({ page }) => {
      const { threadId, taskId } = await idleTask(page, `Slash model ${size.name}`);
      await page.goto(`/thread/${threadId}/${taskId}`);
      const task = page.locator('section.pane-task');
      const input = box(page, 'task');
      let posted = 0;
      page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/api/tasks/${taskId}/messages`)) posted++; });

      const model = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/model$`));
      await input.fill('/model opus');
      await send(page, 'task', size.touch);
      expect(await model).toEqual({ model: 'opus' });
      await expect(task.locator('.composer-status')).toHaveText('Model set to Opus.');
      await expect(input).toHaveValue('');
      await expect(task.getByRole('button', { name: /^Task model and effort: Opus/ })).toBeVisible();

      const effort = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/effort$`));
      await input.fill('/effort high');
      await send(page, 'task', size.touch);
      expect(await effort).toEqual({ effort: 'high' });
      await expect(task.locator('.composer-status')).toHaveText("Effort set to high, from the task's next start.");
      await expect.poll(async () => ((await (await page.request.get(`/api/tasks/${taskId}`)).json()) as { model: string; effort: string }).effort).toBe('high');

      await input.fill('/effort huge');
      await send(page, 'task', size.touch);
      await expect(task.getByRole('alert')).toHaveText('Unknown effort “huge”. Use low, medium, high, xhigh, max or default.');
      await expect(input).toHaveValue('/effort huge');

      // /mode bypass asks first, as the mode button does.
      await input.fill('/mode bypass');
      await send(page, 'task', size.touch);
      const confirm = page.getByRole('alertdialog', { name: 'Switch to Bypass?' });
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      // A whole command with no argument sends on Enter even with the menu open.
      await input.fill('/stop');
      await send(page, 'task', size.touch);
      await expect(task.getByRole('alert')).toHaveText('The task isn’t running.');
      await input.fill('');
      expect(posted).toBe(0);
      await expect(task.locator('.msg-user .msg-text').filter({ hasText: /^\// })).toHaveCount(0);
    });

    test('the Router tab: only its commands; /rename renames, /new makes a thread, /mac opens the picker', async ({ page }) => {
      const threadId = await made(page, `Slash router ${size.name}`);
      await page.goto(`/thread/${threadId}/router`);
      await machinesOnline(page);
      const router = page.locator('section.pane-router');
      const input = box(page, 'router');

      await input.fill('/');
      await expect(menu(page)).toBeVisible();
      const names = await optionNames(page);
      expect(names.slice(0, 5)).toEqual(['model', 'effort', 'new', 'rename', 'archive']);
      expect(names.slice(5, 7).sort()).toEqual(['mac', 'pc']);
      expect(names.slice(7)).toEqual(['help', 'compact', 'context', 'usage']);
      await expect(menu(page).locator('.qp-group-label')).toHaveText(['Switchboard', 'Claude']);

      const title = `Renamed by slash ${size.name} ${Date.now()}`;
      await input.fill(`/rename ${title}`);
      await send(page, 'router', size.touch);
      await expect(router.locator('.composer-status')).toHaveText(`Renamed to “${title}”.`);
      await expect.poll(async () => ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { thread: { title: string } }).thread.title).toBe(title);

      // /model in the Router tab sets the thread's default for new tasks.
      const patch = nextBody(page, 'PATCH', new RegExp(`/api/threads/${threadId}$`));
      await input.fill('/model haiku');
      await send(page, 'router', size.touch);
      expect(await patch).toEqual({ taskModel: 'haiku' });
      await expect(router.locator('.composer-status')).toHaveText('New tasks in this thread use Haiku.');

      // /mode is for a task tab.
      await input.fill('/mode auto');
      await send(page, 'router', size.touch);
      await expect(router.getByRole('alert')).toHaveText('/mode works in a task tab.');

      await input.fill('/mac');
      await send(page, 'router', size.touch);
      if (!size.touch) await send(page, 'router', size.touch);
      await expect(page.getByRole('dialog', { name: 'Project on the mac' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(input).toHaveValue('');

      const fresh = `Made by slash ${size.name} ${Date.now()}`;
      await input.fill(`/new ${fresh}`);
      await send(page, 'router', size.touch);
      await expect(page).not.toHaveURL(new RegExp(`/thread/${threadId}/`));
      await expect(page).toHaveURL(/\/thread\/[0-9a-f-]+\/router$/);
      const id = new URL(page.url()).pathname.split('/')[2];
      created.push(id);
      await expect.poll(async () => ((await (await page.request.get(`/api/threads/${id}`)).json()) as { thread: { title: string } }).thread.title).toBe(fresh);
    });
  });
}

test.describe('desktop only', () => {
  test.use({ viewport: { width: DESKTOP.width, height: DESKTOP.height } });

  test('/help opens the whole list; /archive archives the thread and goes home', async ({ page }) => {
    const threadId = await made(page, `Slash archive ${Date.now()}`);
    await page.goto(`/thread/${threadId}/router`);
    const input = box(page, 'router');
    await input.fill('/help');
    await input.press('Enter');
    await expect(input).toHaveValue('/');
    await expect(menu(page)).toBeVisible();
    await expect(page.locator('section.pane-router .composer-status')).toHaveText('Every command: type to filter, Tab to complete.');
    await input.fill('/archive ');
    await input.press('Enter');
    await expect(page).toHaveURL(/:7795\/$/);
    await expect.poll(async () => typeof ((await (await page.request.get(`/api/threads/${threadId}`)).json()) as { thread: { archivedAt: unknown } }).thread.archivedAt).toBe('string');
  });

  test("without commands_changed the menu still has the names from Claude's init", async ({ page }) => {
    const { threadId, taskId } = await idleTask(page, `Slash init names ${Date.now()}`, 'nocommands');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await box(page, 'task').fill('/');
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).locator('.qp-group-label')).toHaveText(['Switchboard', 'Claude', 'Skills and commands']);
    const names = await optionNames(page);
    for (const want of ['compact', 'context', 'review-pr', 'superpowers:brainstorming']) expect(names).toContain(want);
    for (const hidden of ['color', '__remote-workflow']) expect(names).not.toContain(hidden);
  });
});

test.describe('the slash menu in a short window', () => {
  test.use({ viewport: { width: 1000, height: 500 } });

  test('shows only whole rows', async ({ page }) => {
    const { threadId, taskId } = await idleTask(page, `Slash rows ${Date.now()}`);
    await page.goto(`/thread/${threadId}/${taskId}`);
    await box(page, 'task').fill('/');
    await expect(menu(page)).toBeVisible();
    expect(await wholeRows(menu(page))).toEqual({ overflows: true, whole: true });
  });
});
