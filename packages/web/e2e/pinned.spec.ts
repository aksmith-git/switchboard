import { expect, test } from '@playwright/test';
import { machinesOnline, newThread } from './helpers.ts';

// The router tab (and a task tab, userCollapse.spec.ts) pins the user's last message at the top once it scrolls out of view above: one line, a tap shows all of
// it, and "Show in chat" scrolls back to it. The fake router only echoes the message, so the test adds a tall block
// after the reply (a long answer) and scrolls to the end.

const QUESTION = ['What is the plan for the release?', 'Second line', 'Third line'].join('\n');

for (const [name, viewport] of [['phone', { width: 375, height: 667 }], ['desktop', { width: 1440, height: 900 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport, ...(name === 'phone' ? { hasTouch: true, isMobile: true } : {}) });

    test('pins the last message once it scrolls out of view, and opens it on a tap', async ({ page }) => {
      const id = await newThread(page, `Pinned ${name}`);
      await page.goto(`/thread/${id}/router`);
      await machinesOnline(page);
      const pinned = page.getByTestId('pinned-question');
      // Short conversation: the message is in view, nothing pinned.
      const first = await page.request.post(`/api/threads/${id}/messages`, { data: { text: 'hello' } });
      expect(first.ok()).toBe(true);
      await expect(page.locator('.msg-router').filter({ hasText: 'echo: hello' })).toBeVisible();
      await expect(pinned).toHaveCount(0);

      const res = await page.request.post(`/api/threads/${id}/messages`, { data: { text: QUESTION } });
      expect(res.ok()).toBe(true);
      await expect(page.locator('.msg-router').filter({ hasText: 'Third line' })).toBeVisible();
      const pane = page.locator('.pane-body').filter({ has: page.locator('.msg-user') });
      const toEnd = () => pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
      await pane.evaluate(el => {
        const block = document.createElement('div');
        block.style.height = '2000px';
        el.querySelector('.conversation')!.append(block);
      });
      await toEnd();
      const bar = pinned.getByRole('button', { name: /^Your last message: What is the plan for the release\?/ });
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute('aria-expanded', 'false');
      // One line while closed; all three open.
      const text = bar.locator('.pinned-q-text');
      const closed = (await text.boundingBox())!.height;
      expect(closed).toBeLessThan(30);

      await bar.click();
      const openText = pinned.getByTestId('pinned-question-text');
      const collapse = pinned.getByRole('button', { name: 'Collapse your last message' });
      await expect(collapse).toHaveAttribute('aria-expanded', 'true');
      expect((await openText.boundingBox())!.height).toBeGreaterThan(closed * 2.5);
      // Open, the text is selectable, and selecting (or tapping) it does not close the bar; the chevron does.
      expect(await openText.evaluate(el => getComputedStyle(el).userSelect)).toBe('text');
      await openText.evaluate(el => { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); });
      expect(await page.evaluate(() => getSelection()!.toString())).toContain('Second line');
      await openText.click({ position: { x: 20, y: 10 } });
      await expect(collapse).toBeVisible();
      await collapse.click();
      await expect(bar).toHaveAttribute('aria-expanded', 'false');
      await bar.click();
      await expect(collapse).toBeVisible();
      await pinned.getByRole('button', { name: 'Copy', exact: true }).click();
      await expect(pinned.getByRole('status')).toHaveText(/Copied|Could not copy/);
      await pinned.getByRole('button', { name: 'Show in chat' }).click();
      await expect(pinned).toHaveCount(0);
      await expect(page.locator('.msg-user').filter({ hasText: 'What is the plan for the release?' })).toBeInViewport();

      // Back to the end: pinned again, closed.
      await toEnd();
      await expect(bar).toBeVisible();
      await expect(bar).toHaveAttribute('aria-expanded', 'false');
    });
  });
}
