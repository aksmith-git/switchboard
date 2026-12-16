import { expect, test } from '@playwright/test';
import { machinesOnline, taskState, UUID } from './helpers.ts';

// Import chats (/import). The test server seeds made-up sessions on the pc's "demo" (scripts/e2e-server.ts): two Claude
// Code sessions, "Look at the failing test" (just now) and "Tidy the README" (an hour and a half old), and a Codex
// session titled "Dark mode toggle" (half an hour old). Importing makes resting tasks: nothing runs until a message.

const SIZES = [
  { name: 'phone', width: 375, height: 812, touch: true },
  { name: 'desktop', width: 1440, height: 900, touch: false },
] as const;

for (const size of SIZES) {
  test.describe(size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.touch, isMobile: size.touch });

    test('lists chats newest first with their source, searches, filters and imports two into a new thread', async ({ page }) => {
      await page.goto('/import');
      await machinesOnline(page);
      await page.getByRole('combobox', { name: 'Machine' }).selectOption('pc');
      await page.getByRole('combobox', { name: 'Project' }).selectOption('demo');
      const list = page.getByRole('group', { name: 'Chats' });
      const rows = list.locator('.imp-row');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText('Look at the failing test');
      await expect(rows.nth(1)).toContainText('Dark mode toggle');
      await expect(rows.nth(1).locator('.imp-badge')).toHaveText('Codex');
      await expect(rows.nth(2)).toContainText('Tidy the README');
      await expect(rows.nth(2).locator('.imp-badge')).toHaveText('Claude Code');
      expect(await page.locator('.page').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

      await page.getByRole('searchbox', { name: 'Search chats' }).fill('readme');
      await expect(rows).toHaveCount(1);
      await page.getByRole('searchbox', { name: 'Search chats' }).fill('');
      await page.getByRole('button', { name: /^Codex/ }).click();
      await expect(rows).toHaveCount(1);
      await rows.getByRole('checkbox').check();
      await page.getByRole('button', { name: /^All/ }).click();
      await list.getByRole('checkbox', { name: /Tidy the README/ }).check();
      const go = page.getByRole('button', { name: 'Import 2 chats' });
      await expect(go).toBeEnabled();
      await go.click();

      // The workspace opens on the first imported task (in list order: the Codex chat), showing the earlier conversation.
      await expect(page).toHaveURL(new RegExp(`/thread/${UUID}/${UUID}$`));
      const taskId = page.url().split('/').pop()!;
      await expect(page.getByText(/^Imported from the Codex CLI: 2 messages/)).toBeVisible();
      await expect(page.getByText('Added a toggle under Settings, Appearance.')).toBeVisible();
      await expect(page.locator('.msg-target', { hasText: 'earlier' }).first()).toBeVisible();
      // Resting: no process, no usage, until a message is sent.
      await taskState(page, taskId, 'asleep');
      const thread = ((await (await page.request.get(`/api/tasks/${taskId}`)).json()) as { threadId: string }).threadId;
      const tasks = ((await (await page.request.get(`/api/threads/${thread}`)).json()) as { thread: { title: string }; tasks: { title: string; state: string; importedFrom?: { agent: string } }[] });
      expect(tasks.thread.title).toBe('Imported chats');
      expect(tasks.tasks.map(t => [t.title, t.state, t.importedFrom?.agent])).toEqual([['Dark mode toggle', 'asleep', 'codex'], ['Tidy the README', 'asleep', 'claude']]);
    });
  });
}

test('the desktop rail opens Import chats', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await machinesOnline(page);
  await page.getByRole('button', { name: 'Import chats' }).click();
  await expect(page).toHaveURL(/\/import$/);
  await expect(page.getByRole('button', { name: 'Import chats' })).toHaveAttribute('aria-current', 'true');
  await expect(page.getByRole('searchbox', { name: 'Search chats' })).toBeVisible();
});
