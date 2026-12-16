import { expect, test, type Page } from '@playwright/test';
import { machinesOnline, newThread, taskState } from './helpers.ts';

// Claude or GPT for tasks started from the Router composer (the model pill's AI group, aiChoice.ts; composer.ts
// gptFor): Claude by default; GPT where the machine's Codex is ready (the pc, the fake Codex), and the reason where it
// is not (the e2e server's mac reports Codex signed out).

async function pickGpt(page: Page): Promise<string> {
  const threadId = await newThread(page, `GPT ${Date.now()}`);
  await page.goto(`/thread/${threadId}/router`);
  await machinesOnline(page);
  const router = page.locator('section.pane-router');
  await router.getByRole('button', { name: /^Model and effort for new tasks/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Claude' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitemradio', { name: 'GPT (Codex)' }).click();
  await expect(page.getByRole('menuitemradio', { name: 'GPT (Codex)' })).toHaveAttribute('aria-checked', 'true');
  // Claude's model and effort do not apply to GPT.
  await expect(page.getByRole('menuitemradio', { name: 'Opus' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(router.getByRole('button', { name: /^AI for new tasks: GPT/ })).toHaveText('GPT');
  return threadId;
}

async function sendGpt(page: Page, threadId: string, text: string): Promise<string> {
  const composer = page.locator('section.pane-router .composer');
  await composer.locator('.composer-input').fill(text);
  const sent = page.waitForResponse(r => r.url().endsWith(`/api/threads/${threadId}/messages`) && r.request().method() === 'POST');
  await composer.getByRole('button', { name: 'Send' }).click();
  const res = await sent;
  expect(res.request().postDataJSON()).toMatchObject({ agent: 'codex' });
  const { task } = (await res.json()) as { task: { id: string; agent?: string } };
  expect(task.agent).toBe('codex');
  return task.id;
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('GPT on the pc starts a GPT task; on the mac, signed out of Codex, the composer says why and sends nothing', async ({ page }) => {
    const threadId = await pickGpt(page);
    const composer = page.locator('section.pane-router .composer');
    // The mac first: the reason shows while it is the target, and Send does not send.
    await composer.locator('.composer-input').fill('@mac/ios hello');
    await expect(composer.locator('.gpt-note')).toContainText('Codex is signed out on the mac: run `codex login` there');
    await composer.getByRole('button', { name: 'Send' }).click();
    await expect(composer.locator('.composer-error')).toContainText('Codex is signed out on the mac');
    await expect(composer.locator('.composer-input')).toHaveValue('@mac/ios hello');

    const taskId = await sendGpt(page, threadId, '@pc hello gpt');
    await taskState(page, taskId, 'idle');
    // The GPT task's pane: a GPT label, not Claude's model and effort pill.
    await page.goto(`/thread/${threadId}/${taskId}`);
    await expect(page.locator('section.pane-task .gpt-pill')).toHaveText('GPT');
    await expect(page.locator('section.pane-task .model-pill[aria-haspopup]')).toHaveCount(0);
    // A new page load is Claude again.
    await expect(page.locator('section.pane-router').getByRole('button', { name: /^Model and effort for new tasks/ })).toBeVisible();
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('GPT is picked in the pill and the task starts on GPT', async ({ page }) => {
    const threadId = await pickGpt(page);
    await sendGpt(page, threadId, '@pc hello phone');
  });
});
