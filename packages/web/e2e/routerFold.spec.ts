import { expect, test, type Page } from '@playwright/test';
import { newThread } from './helpers.ts';

// Long router replies fold to their first lines behind Show more / Show less (fold.ts, FoldedMarkdown.tsx). With no
// "mcp" lines the fake router echoes the message, so a long message in gives a long router reply out.

const LONG = Array.from({ length: 12 }, (_, i) => `- point ${i + 1} of a long report that goes on and on`).join('\n');

async function ask(page: Page, threadId: string, text: string): Promise<void> {
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text } });
  expect(res.ok()).toBe(true);
}

for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 375, height: 812 }, true]] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('a long reply is folded, the toggle opens and closes it, and short messages are untouched', async ({ page }) => {
      const threadId = await newThread(page, 'Fold router');
      await ask(page, threadId, LONG);
      await page.goto(`/thread/${threadId}/router`);
      const pane = page.locator('section.pane-router');
      const reply = pane.locator('.msg-router').filter({ hasText: 'point 12' });
      await expect(reply.locator('.fold')).toHaveAttribute('data-open', 'false');
      const body = reply.locator('.fold-body');
      const folded = (await body.boundingBox())!.height;
      const toggle = reply.getByRole('button', { name: 'Show more' });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(touch ? 40 : 28);

      await toggle.click();
      await expect(reply.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
      expect((await body.boundingBox())!.height).toBeGreaterThan(folded * 1.5);
      await expect(reply.locator('.fold')).toHaveAttribute('data-open', 'true');

      await reply.getByRole('button', { name: 'Show less' }).click();
      await expect(reply.locator('.fold')).toHaveAttribute('data-open', 'false');

      // The user's own long message and a short reply are never folded.
      await expect(pane.locator('.msg-user .fold')).toHaveCount(0);
      await ask(page, threadId, 'hello there');
      const short = pane.locator('.msg-router').filter({ hasText: 'echo: hello there' });
      await expect(short).toBeVisible();
      await expect(short.locator('.fold')).toHaveCount(0);
      await expect(short.getByRole('button')).toHaveCount(0);
    });

    test('an opened reply stays open when a live update arrives', async ({ page }) => {
      const threadId = await newThread(page, 'Fold live');
      await ask(page, threadId, LONG);
      await page.goto(`/thread/${threadId}/router`);
      const pane = page.locator('section.pane-router');
      const reply = pane.locator('.msg-router').filter({ hasText: 'point 12' });
      await reply.getByRole('button', { name: 'Show more' }).click();
      await expect(reply.locator('.fold')).toHaveAttribute('data-open', 'true');

      // A second message arrives live; the first stays as the reader left it.
      await ask(page, threadId, 'second question');
      await expect(pane.locator('.msg-router').filter({ hasText: 'echo: second question' })).toBeVisible();
      await expect(reply.locator('.fold')).toHaveAttribute('data-open', 'true');
    });

    test('links inside a folded reply keep working and the markdown renders', async ({ page }) => {
      const threadId = await newThread(page, 'Fold md');
      await ask(page, threadId, `**Heading line** with [a link](https://example.com/x)\n${LONG}`);
      await page.goto(`/thread/${threadId}/router`);
      const reply = page.locator('section.pane-router .msg-router').filter({ hasText: 'point 12' });
      await expect(reply.locator('strong')).toHaveText('Heading line');
      await expect(reply.locator('a[href="https://example.com/x"]')).toHaveAttribute('target', '_blank');
    });
  });
}
