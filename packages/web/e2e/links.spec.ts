import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Links in chat open outside the app (links.ts): every markdown link (and bare URL) has target=_blank and
// rel="noopener noreferrer", a javascript: link renders as text, a click opens a new page and leaves this one as it
// was, and the document's click listener also covers links added later and same-origin links stay in the app. The
// iOS home-screen app's hand-over to Safari is faked with an iPhone user agent and navigator.standalone: Chromium
// cannot open x-safari-https://, so the link opens the usual way after the wait.

const REPLY = 'see [the docs](https://example.com/docs) and https://example.org/bare and [settings](/settings) and [bad](javascript:alert(1))';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

/** External pages answer from here, so nothing leaves the machine. */
async function fakeWeb(context: BrowserContext): Promise<void> {
  await context.route(/^https:\/\/example\.(com|org)\//, r => r.fulfill({ contentType: 'text/html', body: '<title>External</title><p>outside</p>' }));
}

/** A task whose reply has the links in it, open in its pane, with a draft in the composer. */
async function replyWithLinks(page: Page, title: string) {
  const threadId = await newThread(page, title);
  const taskId = await directTask(page, threadId, REPLY);
  await taskState(page, taskId, 'idle');
  await page.goto(`/thread/${threadId}/${taskId}`);
  await machinesOnline(page);
  const pane = page.locator('section.pane-task');
  const reply = pane.locator('.msg-assistant').last();
  await expect(reply).toContainText('echo: see the docs');
  const box = pane.getByRole('textbox', { name: 'Message to this task' });
  await box.fill('half-written draft');
  return { pane, reply, box, url: page.url() };
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('external links open a new page with no opener, and this one stays as it was', async ({ page, context }) => {
    await fakeWeb(context);
    const { reply, box, url } = await replyWithLinks(page, 'Links');

    const docs = reply.getByRole('link', { name: 'the docs' });
    await expect(docs).toHaveAttribute('href', 'https://example.com/docs');
    await expect(docs).toHaveAttribute('target', '_blank');
    await expect(docs).toHaveAttribute('rel', /\bnoopener\b/);
    await expect(docs).toHaveAttribute('rel', /\bnoreferrer\b/);
    // A bare URL is a link too.
    const bare = reply.getByRole('link', { name: 'https://example.org/bare' });
    await expect(bare).toHaveAttribute('target', '_blank');
    await expect(bare).toHaveAttribute('rel', 'noopener noreferrer');
    // A same-origin link keeps its address; a javascript: link is only text.
    await expect(reply.getByRole('link', { name: 'settings' })).toHaveAttribute('href', '/settings');
    await expect(reply.getByRole('link', { name: 'bad' })).toHaveCount(0);
    await expect(reply.locator('.md-dropped-link')).toHaveText('bad');
    await expect(reply.locator('a[href^="javascript"]')).toHaveCount(0);

    for (const [link, address] of [[docs, 'https://example.com/docs'], [bare, 'https://example.org/bare']] as const) {
      const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
      await popup.waitForLoadState();
      expect(popup.url()).toBe(address);
      expect(await popup.evaluate(() => window.opener)).toBeNull();
      await popup.close();
    }
    expect(page.url()).toBe(url);
    await expect(box).toHaveValue('half-written draft');
    await expect(reply).toBeVisible();
  });

  test('links added later are covered, and same-origin links stay in the app', async ({ page, context }) => {
    await fakeWeb(context);
    const { pane, url } = await replyWithLinks(page, 'Later links');

    // A link with no target, added after the page started (as a live update would): it still opens a new page.
    await pane.locator('.msg-assistant').last().evaluate(el => {
      const a = document.createElement('a');
      a.href = 'https://example.com/later';
      a.textContent = 'later link';
      el.append(a);
    });
    const [popup] = await Promise.all([page.waitForEvent('popup'), pane.getByRole('link', { name: 'later link' }).click()]);
    await popup.waitForLoadState();
    expect(popup.url()).toBe('https://example.com/later');
    await popup.close();
    expect(page.url()).toBe(url);

    // A same-origin link without a target goes where it points, in this page, as before.
    let popups = 0;
    page.on('popup', () => { popups += 1; });
    await pane.evaluate(el => {
      const a = document.createElement('a');
      a.href = '/settings';
      a.textContent = 'in-app link';
      el.append(a);
    });
    await pane.getByRole('link', { name: 'in-app link' }).click();
    await page.waitForURL('**/settings');
    expect(popups).toBe(0);
  });
});

test.describe('iOS home-screen app', () => {
  test.use({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, hasTouch: true, isMobile: true });

  test('hands the link to Safari and, when Safari does not come up, opens it the usual way', async ({ page, context }) => {
    await fakeWeb(context);
    await page.addInitScript(() => { Object.defineProperty(navigator, 'standalone', { value: true }); });
    const threadId = await newThread(page, 'Safari');
    const taskId = await directTask(page, threadId, REPLY);
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const reply = page.locator('section.pane-task .msg-assistant').last();
    await expect(reply).toContainText('echo: see the docs');
    const url = page.url();

    // target=_blank alone would open the page at once; the hand-over waits SAFARI_WAIT_MS (1.2 s) for Safari first.
    const link = reply.getByRole('link', { name: 'the docs' });
    await link.scrollIntoViewIfNeeded();
    const before = Date.now();
    const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 5000 }), link.tap()]);
    expect(Date.now() - before).toBeGreaterThanOrEqual(1000);
    await popup.waitForLoadState();
    expect(popup.url()).toBe('https://example.com/docs');
    expect(page.url()).toBe(url);
    await expect(reply).toBeVisible();
  });
});
