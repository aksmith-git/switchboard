import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread } from './helpers.ts';

// Your own long messages show collapsed to about three lines (clean cut, ellipsis, no fade) with Show more / Show less;
// short ones are untouched; the router's replies are never folded. The last message also pins at the top (pinned.spec.ts).

const LONG = Array.from({ length: 12 }, (_, i) => `point ${i + 1} of a long request that goes on and on`).join('\n');

async function ask(page: Page, threadId: string, text: string): Promise<void> {
  const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text } });
  expect(res.ok()).toBe(true);
}

/** No gradient, mask or shadow over a message's cut-off text. */
async function expectClean(msg: Locator): Promise<void> {
  const bad = await msg.evaluate(el => {
    const out: string[] = [];
    for (const e of [el, ...el.querySelectorAll('*')]) {
      for (const pseudo of [null, '::before', '::after']) {
        const cs = getComputedStyle(e, pseudo);
        if (pseudo && cs.content !== 'none' && cs.content !== 'normal' && cs.backgroundImage !== 'none') out.push(`${pseudo} ${cs.backgroundImage}`);
        if (!pseudo && (cs.backgroundImage !== 'none' || cs.maskImage !== 'none' || cs.boxShadow !== 'none')) out.push(`${e.className} ${cs.backgroundImage} ${cs.maskImage} ${cs.boxShadow}`);
      }
    }
    return out;
  });
  expect(bad).toEqual([]);
}

for (const [name, viewport, touch] of [['desktop', { width: 1280, height: 800 }, false], ['phone', { width: 375, height: 812 }, true]] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });

    test('a long message of yours collapses, the toggle opens and closes it, short ones and replies are untouched', async ({ page }) => {
      const threadId = await newThread(page, 'Collapse router');
      await ask(page, threadId, LONG);
      await ask(page, threadId, 'hello there');
      await page.goto(`/thread/${threadId}/router`);
      const pane = page.locator('section.pane-router');
      const mine = pane.locator('.msg-user').filter({ hasText: 'point 12' });
      const text = mine.locator('.msg-text');
      await expect(text).toHaveClass(/clamped/);
      const lineHeight = parseFloat(await text.evaluate(el => getComputedStyle(el).lineHeight));
      const closed = (await text.boundingBox())!.height;
      expect(closed).toBeLessThanOrEqual(lineHeight * 3 + 2);
      await expectClean(mine);
      const toggle = mine.getByRole('button', { name: 'Show more' });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      // As tall as the app's tap-target token (44px under a coarse pointer, 30px under a fine one).
      const hit = parseFloat(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--hit')));
      expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(hit - 1);

      await toggle.click();
      await expect(mine.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
      await expect(text).not.toHaveClass(/clamped/);
      expect((await text.boundingBox())!.height).toBeGreaterThan(closed * 2.5);
      await mine.getByRole('button', { name: 'Show less' }).click();
      await expect(text).toHaveClass(/clamped/);

      // A short message has no toggle; the router's long echo is shown whole, with no fold anywhere. (Each message's only
      // other button is its sent time.)
      const short = pane.locator('.msg-user').filter({ hasText: 'hello there' });
      await expect(short.getByRole('button', { name: /^Show (more|less)$/ })).toHaveCount(0);
      expect((await short.locator('.msg-text').boundingBox())!.height).toBeLessThanOrEqual(lineHeight + 2);
      const reply = pane.locator('.msg-router').filter({ hasText: 'point 12' });
      await expect(reply).toBeVisible();
      await expect(reply.getByRole('button', { name: /^Show (more|less)$/ })).toHaveCount(0);
      await expect(reply.getByRole('button')).toHaveCount(1);
      await expect(pane.locator('.fold, .fold-body, .fold-toggle')).toHaveCount(0);
      await expect(reply).toContainText('point 1 of');
    });

    test('an opened message stays open when a live update arrives', async ({ page }) => {
      const threadId = await newThread(page, 'Collapse live');
      await ask(page, threadId, LONG);
      await page.goto(`/thread/${threadId}/router`);
      const pane = page.locator('section.pane-router');
      const mine = pane.locator('.msg-user').filter({ hasText: 'point 12' });
      await mine.getByRole('button', { name: 'Show more' }).click();
      await ask(page, threadId, 'second question');
      await expect(pane.locator('.msg-router').filter({ hasText: 'echo: second question' })).toBeVisible();
      await expect(mine.getByRole('button', { name: 'Show less' })).toBeVisible();
      await expect(mine.locator('.msg-text')).not.toHaveClass(/clamped/);
    });

    test('a long message in a task tab collapses too, and pins at the top when scrolled past', async ({ page }) => {
      const threadId = await newThread(page, 'Collapse task');
      await page.goto(`/thread/${threadId}/router`);
      await machinesOnline(page);
      const taskId = await directTask(page, threadId, LONG);
      await page.goto(`/thread/${threadId}/${taskId}`);
      const mine = page.locator('.task-conversation .msg-user');
      await expect(mine.locator('.msg-text')).toHaveClass(/clamped/);
      await expectClean(mine);
      await mine.getByRole('button', { name: 'Show more' }).click();
      await expect(mine.locator('.msg-text')).not.toHaveClass(/clamped/);
      await mine.getByRole('button', { name: 'Show less' }).click();

      const pane = page.locator('.pane-body').filter({ has: page.locator('.task-conversation') });
      await pane.evaluate(el => {
        const block = document.createElement('div');
        block.style.height = '2500px';
        el.querySelector('.conversation')!.append(block);
        el.scrollTop = el.scrollHeight;
      });
      const bar = page.getByTestId('pinned-question').getByRole('button', { name: /^Your last message: point 1 of/ });
      await expect(bar).toBeVisible();
      expect((await bar.locator('.pinned-q-text').boundingBox())!.height).toBeLessThan(30);
      await expectClean(page.getByTestId('pinned-question'));
    });
  });
}
