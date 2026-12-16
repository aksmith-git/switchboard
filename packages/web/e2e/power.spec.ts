import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState, UUID, wholeRows } from './helpers.ts';

// Plan 7 WP3: the model and effort pill in both composers, the project picker (the e2e server's mac has "ios" and
// "website"; the pc only "demo"), Settings' sections, export and clearing the cache, and the command palette. Global
// settings changed here are put back after each test, so the other specs see the defaults.

const PHONE = { name: 'phone', width: 375, height: 812, touch: true } as const;
const DESKTOP = { name: 'desktop', width: 1440, height: 900, touch: false } as const;

const DEFAULTS = { taskModel: null, taskEffort: null, routerModel: null, routerEffort: null, autoArchiveDays: 0, quietWhileOnDesktop: true };

test.afterEach(async ({ request }) => {
  await request.put('/api/settings', { data: DEFAULTS });
});

async function getJson<T>(page: Page, path: string): Promise<T> {
  return (await (await page.request.get(path)).json()) as T;
}

/** Waits for the next request to a path (and method) and answers its JSON body. */
function nextBody(page: Page, method: string, path: RegExp): Promise<unknown> {
  return page.waitForRequest(r => r.method() === method && path.test(new URL(r.url()).pathname)).then(r => JSON.parse(r.postData() ?? 'null'));
}

/** Every named button in the composer's row on one line, left to right, inside the window, 44 px tall on touch. */
async function oneRow(page: Page, pane: string, names: (string | RegExp)[], width: number, touch: boolean): Promise<void> {
  const row = page.locator(`section.pane-${pane} .composer-row`);
  // The pill picks its label from measurements (a ResizeObserver): let it settle.
  try {
    await expect.poll(() => row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  } catch (e) {
    // Say what the row looked like: the widths differ between platforms' fonts, and a bare "1" explains nothing.
    const layout = await row.evaluate(el => JSON.stringify({
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, width: el.getBoundingClientRect().width,
      fit: el.querySelector('.pill-face')?.getAttribute('data-fit'),
      children: Array.from(el.children).map(c => [c.className || c.tagName, c.getBoundingClientRect().width]),
    }));
    throw new Error(`${(e as Error).message}\nrow layout: ${layout}`);
  }
  const boxes = [];
  for (const name of names) {
    const b = await row.getByRole('button', { name }).boundingBox();
    expect(b, String(name)).not.toBeNull();
    boxes.push(b!);
  }
  for (const b of boxes) {
    if (touch) expect(b.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(b.y - boxes[0].y)).toBeLessThanOrEqual(1);
    expect(b.x + b.width).toBeLessThanOrEqual(width);
  }
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i].x, `${names[i]} after ${names[i - 1]}: ${JSON.stringify(boxes)}`).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1);
  }
}

for (const size of [PHONE, DESKTOP]) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test("the pill sets a task's model (live) and effort (next start)", async ({ page }) => {
      const threadId = await newThread(page, `Pill task ${size.name}`);
      const taskId = await directTask(page, threadId, 'hello pill');
      await taskState(page, taskId, 'idle');
      await page.goto(`/thread/${threadId}/${taskId}`);
      const task = page.locator('section.pane-task');
      const pill = task.getByRole('button', { name: /^Task model and effort/ });
      await expect(pill).toHaveAccessibleName("Task model and effort: Claude's default, effort default");
      await expect(pill.locator('.pill-face')).toHaveText('Default');

      await pill.click();
      const menu = page.getByRole('menu', { name: 'Task model and effort' });
      await expect(menu.getByRole('menuitemradio', { name: 'Default' }).first()).toHaveAttribute('aria-checked', 'true');
      await expect(menu.getByRole('menuitemradio', { name: 'Default' }).first()).toBeFocused();
      const model = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/model$`));
      await menu.getByRole('menuitemradio', { name: 'Opus' }).click();
      expect(await model).toEqual({ model: 'opus' });
      await expect.poll(async () => (await getJson<{ model: string | null }>(page, `/api/tasks/${taskId}`)).model).toBe('opus');
      // The menu stays open for the effort; its note says when effort applies.
      await expect(menu.getByText("Effort applies at the task's next start.")).toBeVisible();
      await expect(menu.getByRole('menuitemradio', { name: 'Opus' })).toHaveAttribute('aria-checked', 'true');
      const effort = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/effort$`));
      await menu.getByRole('menuitemradio', { name: 'high', exact: true }).click();
      expect(await effort).toEqual({ effort: 'high' });
      await expect.poll(async () => (await getJson<{ effort: string | null }>(page, `/api/tasks/${taskId}`)).effort).toBe('high');
      await expect(pill.locator('.pill-face')).toHaveText('Opus · high');
      // Arrow keys move through both groups; Esc closes and gives the focus back.
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitemradio', { name: 'xhigh' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(pill).toBeFocused();
      // The coordinator's notice is in the transcript.
      await expect(task.locator('.status-line').filter({ hasText: /effort/i }).first()).toBeVisible();
    });

    test("the Router pill sets the thread's defaults, falling back visibly to Settings; new tasks get them", async ({ page }) => {
      await page.request.put('/api/settings', { data: { taskModel: 'sonnet' } });
      const threadId = await newThread(page, `Pill router ${size.name}`);
      await page.goto(`/thread/${threadId}/router`);
      await machinesOnline(page);
      const router = page.locator('section.pane-router');
      const pill = router.getByRole('button', { name: /^Model and effort for new tasks/ });
      await expect(pill).toHaveAccessibleName('Model and effort for new tasks: Sonnet (from Settings), effort default');
      await expect(pill.locator('.pill-face')).toHaveText(size.touch ? /^(Default \(Sonnet\)|Sonnet)$/ : 'Default (Sonnet)');

      await pill.click();
      const menu = page.getByRole('menu', { name: 'Model and effort for new tasks' });
      await expect(menu.getByText('Defaults for new tasks in this thread')).toBeVisible();
      await expect(menu.getByRole('menuitemradio', { name: 'Default (Sonnet)' })).toHaveAttribute('aria-checked', 'true');
      const patch = nextBody(page, 'PATCH', new RegExp(`/api/threads/${threadId}$`));
      await menu.getByRole('menuitemradio', { name: 'Haiku' }).click();
      expect(await patch).toEqual({ taskModel: 'haiku' });
      const patch2 = nextBody(page, 'PATCH', new RegExp(`/api/threads/${threadId}$`));
      await menu.getByRole('menuitemradio', { name: 'low', exact: true }).click();
      expect(await patch2).toEqual({ taskEffort: 'low' });
      await expect.poll(async () => {
        const { thread } = await getJson<{ thread: { taskModel: string | null; taskEffort: string | null } }>(page, `/api/threads/${threadId}`);
        return [thread.taskModel, thread.taskEffort];
      }).toEqual(['haiku', 'low']);
      await page.keyboard.press('Escape');
      await expect(pill.locator('.pill-face')).toHaveText(/^(Haiku · low|H · low)$/);

      // A task started in the thread takes its defaults.
      const taskId = await directTask(page, threadId, 'hello defaults');
      const task = await getJson<{ model: string | null; effort: string | null }>(page, `/api/tasks/${taskId}`);
      expect([task.model, task.effort]).toEqual(['haiku', 'low']);
    });

    test('the @mac chip opens the project picker; the pick is sent as the body project and the task starts there', async ({ page }) => {
      const threadId = await newThread(page, `Picker ${size.name}`);
      await page.goto(`/thread/${threadId}/router`);
      await machinesOnline(page);
      const router = page.locator('section.pane-router');
      const chip = router.getByRole('button', { name: '@mac' });
      await chip.click();
      const picker = page.getByRole('dialog', { name: 'Project on the mac' });
      await expect(picker).toBeVisible();
      const search = picker.getByRole('combobox', { name: 'Find a project on the mac' });
      await expect(search).toBeFocused();
      const box = (await picker.boundingBox())!;
      if (size.touch) {
        // A full-height sheet on the phone.
        expect(box.height).toBeGreaterThanOrEqual(size.height - 1);
        expect(box.width).toBeGreaterThanOrEqual(size.width - 1);
      } else {
        // A popover just above the chip.
        const c = (await chip.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(c.y + 1);
        expect(box.width).toBeLessThan(400);
      }
      const options = picker.getByRole('option');
      await expect(options.nth(0)).toContainText('Let the router choose');
      await expect(options.nth(1)).toContainText('ios');
      await expect(options.nth(2)).toContainText('website');
      await expect(options).toHaveCount(3);
      await search.fill('web');
      await expect(options).toHaveCount(1);
      await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Enter');
      await expect(picker).toHaveCount(0);
      await expect(router.getByRole('button', { name: '@mac · website' })).toHaveAttribute('aria-pressed', 'true');
      const textbox = router.getByRole('textbox', { name: 'Message' });
      await expect(textbox).toHaveValue('@mac/website ');
      await expect(textbox).toBeFocused();
      await page.keyboard.type('hello project');
      const [res] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/threads/${threadId}/messages`)),
        router.getByRole('button', { name: 'Send' }).click(),
      ]);
      expect(JSON.parse(res.request().postData()!)).toEqual({ text: '@mac hello project', ifOffline: 'refuse', project: 'website', agent: 'claude' });
      const result = (await res.json()) as { target: string; task: { id: string; machine: string; project: string } };
      expect(result.target).toBe('task');
      expect([result.task.machine, result.task.project]).toEqual(['mac', 'website']);
      await expect(router.locator('.task-list')).toContainText('mac · website');
      await expect(textbox).toHaveValue('');

      // Recently used comes first next time; "Let the router choose" stays first; Clear appears once @mac is set.
      await chip.click();
      await expect(options.nth(1)).toContainText('website');
      await expect(options.nth(1)).toContainText('recent');
      await picker.getByRole('option', { name: /Let the router choose/ }).click();
      await expect(textbox).toHaveValue('@mac ');
      await router.getByRole('button', { name: '@mac' }).click();
      await expect(picker.getByRole('option').last()).toContainText('Clear @mac');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await expect(textbox).toHaveValue('');
      // Esc closes and gives the focus back to the chip.
      await chip.click();
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(chip).toBeFocused();
    });

    test('typing @mac/ offers the projects inline', async ({ page }) => {
      const threadId = await newThread(page, `Inline ${size.name}`);
      await page.goto(`/thread/${threadId}/router`);
      await machinesOnline(page);
      const router = page.locator('section.pane-router');
      const textbox = router.getByRole('textbox', { name: 'Message' });
      await textbox.fill('@mac/');
      const inline = router.getByRole('listbox', { name: 'Projects on the mac' });
      await expect(inline.getByRole('option')).toHaveCount(2);
      await textbox.press('w');
      await expect(inline.getByRole('option')).toHaveText([/website/]);
      await textbox.press('Enter');
      await expect(textbox).toHaveValue('@mac/website ');
      await expect(inline).toHaveCount(0);
      await expect(router.getByRole('button', { name: '@mac · website' })).toBeVisible();
    });

    test('Settings: every section, each folding and remembered', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      const titles = ['Defaults', 'Threads', 'Appearance', 'Status bar', 'Notifications', 'Machines', 'Data', 'Keyboard shortcuts', 'About', 'Install'];
      const closed = ['Status bar', 'Data', 'Keyboard shortcuts', 'About', 'Install'];
      for (const title of titles) {
        await expect(settings.getByRole('button', { name: title, exact: true })).toHaveAttribute('aria-expanded', String(!closed.includes(title)));
      }
      await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
      await settings.getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click();
      await page.reload();
      await expect(page.locator('.page-settings').getByRole('button', { name: 'Defaults', exact: true })).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('.page-settings').getByRole('button', { name: 'Keyboard shortcuts', exact: true })).toHaveAttribute('aria-expanded', 'true');
      await expect(settings.locator('.kv-list').first()).toContainText('Ctrl/Cmd+K');
      const over = await page.locator('.page').evaluate(el => el.scrollWidth - el.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
    });

    test('Settings: Defaults and Threads save to the coordinator and to prefs', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      const put = nextBody(page, 'PUT', /\/api\/settings$/);
      await settings.getByRole('combobox', { name: 'Default task model' }).selectOption('opus');
      expect(await put).toEqual({ taskModel: 'opus' });
      const put2 = nextBody(page, 'PUT', /\/api\/settings$/);
      await settings.getByRole('combobox', { name: 'Router effort' }).selectOption('max');
      expect(await put2).toEqual({ routerEffort: 'max' });
      await expect.poll(async () => (await getJson<{ taskModel: string; routerEffort: string }>(page, '/api/settings')).routerEffort).toBe('max');
      expect((await getJson<{ taskModel: string }>(page, '/api/settings')).taskModel).toBe('opus');

      await settings.getByRole('combobox', { name: 'Sort threads' }).selectOption('name');
      await settings.getByRole('combobox', { name: 'Group threads by' }).selectOption('machine');
      expect(await page.evaluate(() => [localStorage.getItem('switchboard.threadSort'), localStorage.getItem('switchboard.threadGroupBy')])).toEqual(['"name"', '"machine"']);
      const put3 = nextBody(page, 'PUT', /\/api\/settings$/);
      await settings.getByRole('radiogroup', { name: 'Auto-archive' }).getByRole('radio', { name: '14 days' }).click();
      expect(await put3).toEqual({ autoArchiveDays: 14 });
      await expect(settings.getByRole('radiogroup', { name: 'Auto-archive' }).getByRole('radio', { name: '14 days' })).toHaveAttribute('aria-checked', 'true');
      await settings.getByRole('switch', { name: 'Show archived' }).click();
      await expect(settings.getByRole('switch', { name: 'Show archived' })).toHaveAttribute('aria-checked', 'false');
      expect(await page.evaluate(() => localStorage.getItem('switchboard.showArchived'))).toBe('false');
      await page.reload();
      await expect(page.locator('.page-settings').getByRole('combobox', { name: 'Sort threads' })).toHaveValue('name');
      await page.evaluate(() => { for (const k of ['threadSort', 'threadGroupBy', 'showArchived']) localStorage.removeItem(`switchboard.${k}`); });
    });

    test('Settings: density and text size change rows and type app-wide', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      const head = settings.locator('.machine-head').first();
      const rowBefore = (await head.boundingBox())!.height;
      const fontBefore = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      await settings.getByRole('radiogroup', { name: 'Density' }).getByRole('radio', { name: 'Comfortable' }).click();
      await expect(page.locator('html')).toHaveCSS('--sb-row-scale', '1.25');
      await expect.poll(async () => (await head.boundingBox())!.height).toBeGreaterThan(rowBefore + 5);
      await settings.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio', { name: 'Large' }).click();
      await expect(page.locator('html')).toHaveCSS('--sb-text-scale', '1.15');
      await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeCloseTo(fontBefore * 1.15, 1);
      const label = settings.locator('.set-label').first();
      const labelSize = await label.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      expect(labelSize).toBeCloseTo((size.touch ? 15 : 13) * 1.15, 1);
      // Kept across a reload, and back to the plan 6 sizes at Compact and M.
      await page.reload();
      await expect(page.locator('html')).toHaveCSS('--sb-row-scale', '1.25');
      const s2 = page.locator('.page-settings');
      await s2.getByRole('radiogroup', { name: 'Density' }).getByRole('radio', { name: 'Compact' }).click();
      await s2.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio', { name: 'Medium' }).click();
      await expect.poll(async () => (await s2.locator('.machine-head').first().boundingBox())!.height).toBeCloseTo(rowBefore, 0);
    });

    test('Settings: status bar toggles, machines with stats and projects, shortcuts and About', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      await settings.getByRole('button', { name: 'Status bar', exact: true }).click();
      await expect(settings.getByRole('switch', { name: /^Status bar: / })).toHaveCount(9);
      const fable = settings.getByRole('switch', { name: 'Status bar: Fable usage' });
      await expect(fable).toHaveAttribute('aria-checked', 'true');
      await fable.click();
      await expect(fable).toHaveAttribute('aria-checked', 'false');
      expect(await page.evaluate(() => localStorage.getItem('switchboard.statusItems'))).toBe('{"fable":false}');
      await fable.click();
      expect(await page.evaluate(() => localStorage.getItem('switchboard.statusItems'))).toBe('{}');

      const mac = settings.locator('.machine[data-machine="mac"]');
      await expect(mac.getByLabel('mac load')).toContainText(/Tasks \d+\/\d+/);
      await expect(mac.getByLabel('mac load')).toContainText('Memory 7.5 of 14.9 GB');
      await expect(mac.locator('.chip-mono')).toHaveText(['listed · 2']);
      const show = mac.getByRole('button', { name: '2 projects, show' });
      await show.click();
      const list = mac.getByRole('list', { name: 'Projects on the mac' });
      await expect(list.locator('.pl-name')).toHaveText(['ios', 'website']);
      await expect(list.locator('li[data-project="website"] .pl-path')).toContainText('website');

      await settings.getByRole('button', { name: 'About', exact: true }).click();
      await expect(settings.locator('[data-about="build"]')).toHaveText(/^[0-9a-f]{12} · built /);
      await expect(settings.locator('[data-about="server"]')).toContainText(/server time .* · \d+ ms round trip/);
      await expect(settings.locator('[data-about="machine-pc"]')).toContainText('runner 0.0.0-test · Claude 9.9.9');
    });

    test('Settings: export a thread as markdown', async ({ page }) => {
      const threadId = await newThread(page, `Export me ${size.name}`);
      const taskId = await directTask(page, threadId, 'hello export');
      await taskState(page, taskId, 'idle');
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      await settings.getByRole('button', { name: 'Data', exact: true }).click();
      await settings.getByRole('combobox', { name: 'Thread to export' }).selectOption(threadId);
      const [download] = await Promise.all([page.waitForEvent('download'), settings.getByRole('button', { name: 'Export' }).click()]);
      expect(download.suggestedFilename()).toMatch(new RegExp(`^export-me-${size.name}-\\d{4}-\\d{2}-\\d{2}\\.md$`));
      const md = readFileSync((await download.path())!, 'utf8');
      expect(md).toContain(`# Export me ${size.name}`);
      expect(md).toContain('## Router');
      expect(md).toContain('**You** → @pc');
      expect(md).toContain('## Task: hello export');
      expect(md).toContain('**Claude**');
      await expect(settings.getByRole('status')).toContainText(`Saved export-me-${size.name}`);
    });

    test('Settings: clearing the offline cache keeps the theme and drops the rest', async ({ page }) => {
      await page.goto('/settings');
      await machinesOnline(page);
      const settings = page.locator('.page-settings');
      await settings.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Dark' }).click();
      await settings.getByRole('button', { name: 'Notifications', exact: true }).click();
      await page.evaluate(async () => { await (await caches.open('switchboard-data')).put('/api/sentinel', new Response('x')); });
      await settings.getByRole('button', { name: 'Data', exact: true }).click();
      await settings.getByRole('button', { name: 'Clear…' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Clear the offline cache?' });
      await expect(confirm).toBeVisible();
      await Promise.all([page.waitForEvent('load'), confirm.getByRole('button', { name: 'Clear and reload' }).click()]);
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      const after = page.locator('.page-settings');
      await expect(after.getByRole('button', { name: 'Notifications', exact: true })).toHaveAttribute('aria-expanded', 'true');
      await expect(after.getByRole('button', { name: 'Data', exact: true })).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(async () => !!(await caches.match('/api/sentinel')))).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem('switchboard.theme'))).toBe('dark');
      await page.evaluate(() => localStorage.removeItem('switchboard.theme'));
    });
  });
}

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('both composers fit one row at 375 px with the chips, the paperclip, the pill and Send, even with a project and long defaults', async ({ page }) => {
    await page.request.put('/api/settings', { data: { taskModel: 'sonnet', taskEffort: 'xhigh' } });
    const threadId = await newThread(page, 'Fit the row');
    const taskId = await directTask(page, threadId, 'hold e2e-never-there-fit');
    await page.goto(`/thread/${threadId}/router`);
    await machinesOnline(page);
    const router = page.locator('section.pane-router');
    await oneRow(page, 'router', ['@mac', '@pc', 'Bypass mode', 'Attach files', /^Model and effort for new tasks/, 'Send'], 375, true);
    // The longest chip: a picked project.
    await router.getByRole('textbox', { name: 'Message' }).fill('@mac/website check');
    await oneRow(page, 'router', ['@mac · website', '@pc', 'Bypass mode', 'Attach files', /^Model and effort for new tasks/, 'Send'], 375, true);
    await expect(router.locator('.model-pill .pill-face')).toHaveAttribute('data-fit', /medium|short/);
    // The task composer while the task runs: mode, paperclip, pill, Stop and Send.
    await page.getByRole('tab', { name: /hold e2e/ }).click();
    await taskState(page, taskId, 'working');
    await oneRow(page, 'task', [/^Permission mode/, 'Attach files', /^Task model and effort/, 'Stop task', 'Send'], 375, true);
    await page.locator('section.pane-task').getByRole('button', { name: 'Stop task' }).click();
  });

  test('the palette opens from the Threads screen and runs a project command into the router composer', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    await page.getByRole('button', { name: 'Switch thread' }).click();
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox', { name: 'Search threads, tasks, projects and commands' });
    await expect(input).toBeFocused();
    await input.fill('website');
    const option = palette.getByRole('option', { name: /New task on mac in website…/ });
    await expect(option).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(palette).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/thread/${UUID}/router$`));
    const textbox = page.locator('section.pane-router').getByRole('textbox', { name: 'Message' });
    await expect(textbox).toHaveValue('@mac/website ');
    await expect(textbox).toBeFocused();
    await textbox.fill('');
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the palette: grouped results, ">" for commands, threads and tasks open', async ({ page }) => {
    const one = await newThread(page, 'Palette wombat');
    const taskId = await directTask(page, one, 'quokka task');
    await taskState(page, taskId, 'idle');
    await page.goto('/');
    await machinesOnline(page);
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox');
    await expect(input).toBeFocused();
    // Empty: threads, then commands.
    await expect(palette.getByRole('group')).toHaveCount(2);
    await expect(palette.getByRole('group').nth(0)).toHaveAccessibleName('Threads');
    await expect(palette.getByRole('group').nth(1)).toHaveAccessibleName('Commands');
    await input.fill('>');
    await expect(palette.getByRole('group')).toHaveCount(1);
    await expect(palette.getByRole('group', { name: 'Commands' }).getByRole('option')).toHaveText(
      ['New thread', 'Go home', 'Open settings', 'Toggle theme', 'Open usage', 'Open sessions', 'Import chats',
        'Archive all finished threads', 'Archive all threads…', 'Unarchive all threads', 'Delete all archived threads…', 'Delete all threads…']);
    await input.fill('quokka');
    // The best match first (Enter opens it). Other specs' tasks share this server, and the fuzzy match can find
    // "quokka" scattered in one whose title holds a temp folder path, so only the top result is pinned.
    await expect(palette.getByRole('group', { name: 'Tasks' }).getByRole('option').first()).toHaveText(/quokka task.*Palette wombat · pc/);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/thread/${one}/${taskId}$`));
    await page.keyboard.press('Control+k');
    await input.fill('wombat');
    await expect(palette.getByRole('group', { name: 'Threads' }).getByRole('option').first()).toContainText('Palette wombat');
    await page.keyboard.press('Escape');
    await expect(palette).toHaveCount(0);
  });

  test('the palette runs commands: theme, settings, usage, sessions, home, new thread', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await machinesOnline(page);
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const run = async (text: string) => {
      await page.keyboard.press('Control+k');
      await palette.getByRole('combobox').fill(text);
      await page.keyboard.press('Enter');
      await expect(palette).toHaveCount(0);
    };
    await run('>toggle theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await run('>theme');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await run('>open settings');
    await expect(page).toHaveURL(/\/settings$/);
    await run('>usage');
    await expect(page).toHaveURL(/\/usage$/);
    await run('>sessions');
    await expect(page).toHaveURL(/\/sessions$/);
    await run('>go home');
    await expect(page).toHaveURL(/\/$/);
    await run('>new thread');
    await expect(page).toHaveURL(new RegExp(`/thread/${UUID}/router$`));
    await page.evaluate(() => localStorage.removeItem('switchboard.theme'));
  });

  test("the palette's thread commands: Model ▸ and Effort ▸ for the tab, rename, export, archive", async ({ page }) => {
    const threadId = await newThread(page, 'Palette commands');
    const taskId = await directTask(page, threadId, 'palette model');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    const input = palette.getByRole('combobox');

    await page.keyboard.press('Control+k');
    await input.fill('>model');
    await expect(palette.getByRole('option', { name: /Model ▸/ })).toContainText('this task');
    await page.keyboard.press('Enter');
    await expect(input).toHaveAccessibleName('Model for this task');
    const model = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/model$`));
    await palette.getByRole('option', { name: 'Sonnet' }).click();
    expect(await model).toEqual({ model: 'sonnet' });
    await expect(palette).toHaveCount(0);
    await expect(page.locator('section.pane-task .model-pill .pill-face')).toHaveText('Sonnet');

    await page.keyboard.press('Control+k');
    await input.fill('>effort');
    await page.keyboard.press('Enter');
    await input.fill('max');
    const effort = nextBody(page, 'POST', new RegExp(`/api/tasks/${taskId}/effort$`));
    await page.keyboard.press('Enter');
    expect(await effort).toEqual({ effort: 'max' });
    await expect(palette).toHaveCount(0);
    await expect(page.locator('section.pane-task .model-pill .pill-face')).toHaveText('Sonnet · max');

    // On the Router tab, Model ▸ sets the thread's defaults.
    await page.goto(`/thread/${threadId}/router`);
    await page.keyboard.press('Control+k');
    await input.fill('>model');
    await expect(palette.getByRole('option', { name: /Model ▸/ })).toContainText('new tasks in this thread');
    await page.keyboard.press('Enter');
    const patch = nextBody(page, 'PATCH', new RegExp(`/api/threads/${threadId}$`));
    await palette.getByRole('option', { name: 'Opus' }).click();
    expect(await patch).toEqual({ taskModel: 'opus' });
    await expect(palette).toHaveCount(0);
    await expect(page.locator('section.pane-router .model-pill .pill-face')).toHaveText('Opus');

    await page.keyboard.press('Control+k');
    await input.fill('>rename');
    await page.keyboard.press('Enter');
    const rename = page.getByRole('dialog', { name: 'Rename thread' });
    await rename.getByRole('textbox').fill('Palette renamed');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(rename).toHaveCount(0);
    await expect.poll(async () => (await getJson<{ thread: { title: string } }>(page, `/api/threads/${threadId}`)).thread.title).toBe('Palette renamed');

    await page.keyboard.press('Control+k');
    await input.fill('>export');
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    expect(download.suggestedFilename()).toMatch(/^palette-renamed-.*\.md$/);

    await page.keyboard.press('Control+k');
    await input.fill('>archive');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(async () => (await getJson<{ thread: { archivedAt: string | null } }>(page, `/api/threads/${threadId}`)).thread.archivedAt).not.toBeNull();
  });
});

test.describe('the project picker in a short window', () => {
  test.use({ viewport: { width: 1000, height: 260 } });

  test('shows only whole rows, and a hover never scrolls the list; the arrow keys do', async ({ page }) => {
    const threadId = await newThread(page, 'Picker short');
    await page.goto(`/thread/${threadId}/router`);
    await machinesOnline(page);
    await page.locator('section.pane-router').getByRole('button', { name: '@mac' }).click();
    const picker = page.getByRole('dialog', { name: 'Project on the mac' });
    const list = picker.getByRole('listbox');
    const options = picker.getByRole('option');
    await expect(options).toHaveCount(3);
    // It overflows here, and the list ends at a row's bottom: no row is cut off.
    expect(await wholeRows(list)).toEqual({ overflows: true, whole: true });

    // Scrolled to the end, so the second row is half shown at the top: hovering it highlights it and leaves the list
    // where it is (it used to scroll it into view, moving the list under the pointer).
    const end = await list.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    const half = await options.nth(1).evaluate((r, l) => l!.getBoundingClientRect().top - r.getBoundingClientRect().top, await list.elementHandle());
    expect(half).toBeGreaterThan(0);
    const second = (await options.nth(1).boundingBox())!;
    await page.mouse.move(second.x + 40, second.y + second.height - 4);
    await page.mouse.move(second.x + 60, second.y + second.height - 3);
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.waitForTimeout(100);
    expect(await list.evaluate(el => el.scrollTop)).toBe(end);

    // The keyboard does scroll its row into view.
    await page.keyboard.press('ArrowUp');
    await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0);
  });
  test('the command palette shows only whole rows too', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('>');
    const list = palette.getByRole('listbox');
    await expect(list.getByRole('option').first()).toBeVisible();
    expect(await wholeRows(list)).toEqual({ overflows: true, whole: true });
  });
});
