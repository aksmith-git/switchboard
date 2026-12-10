import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, newThread, taskState } from './helpers.ts';

// The file viewer (viewer.ts, Viewer.tsx): attachments open over the app instead of the app going to the file. Close,
// Escape, Back and a swipe all close it, and the screen under it is as it was: the same address, the draft, the scroll
// position, focus back on the chip. Open in browser / Open in Safari, Share and Download each do their job, a link to
// an upload in a reply opens it too, and the iOS home-screen app saves through Share instead of a download. Chromium
// has no Web Share, so the iOS tests put in a stand-in that records what it was given.

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082', 'hex');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const LONG = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a long reply`).join('\n\n');

async function upload(page: Page, threadId: string, name: string, body: Buffer | string, mime: string): Promise<string> {
  const res = await page.request.post(`/api/uploads?thread=${threadId}&name=${encodeURIComponent(name)}`, { data: body, headers: { 'content-type': mime } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** A task with a long reply, then a message with two photos and a text file, open in its pane with a draft. */
async function sentFiles(page: Page, title: string) {
  const threadId = await newThread(page, title);
  const taskId = await directTask(page, threadId, LONG);
  await taskState(page, taskId, 'idle');
  const ids = [
    await upload(page, threadId, 'first.png', PNG, 'image/png'),
    await upload(page, threadId, 'second.png', PNG, 'image/png'),
    await upload(page, threadId, 'notes.txt', 'some notes\n', 'text/plain'),
  ];
  const res = await page.request.post(`/api/tasks/${taskId}/messages`, { data: { text: 'three files', attachments: ids } });
  expect(res.ok()).toBe(true);
  await taskState(page, taskId, 'idle');
  await page.goto(`/thread/${threadId}/${taskId}`);
  const pane = page.locator('section.pane-task');
  const chips = pane.locator('.msg-user .att-chip a.att-open');
  await expect(chips).toHaveCount(3);
  const box = pane.getByRole('textbox', { name: 'Message to this task' });
  await box.fill('half-written draft');
  return { threadId, taskId, ids, pane, chips, box };
}

/** The scroll position of the transcript a chip is in. */
const scrollOf = (chip: Locator) => chip.evaluate(el => {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p.scrollTop;
  }
  return -1;
});

/** Scrolls the transcript so the chip sits in the middle, away from either end. */
async function scrollToMiddle(chip: Locator): Promise<number> {
  await chip.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await chip.page().waitForTimeout(200);
  const top = await scrollOf(chip);
  expect(top).toBeGreaterThan(0);
  return top;
}

const dialog = (page: Page) => page.getByRole('dialog');

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a chip opens the viewer; Close, Escape and Back each close it and the screen is as it was', async ({ page }) => {
    const { chips, box, ids } = await sentFiles(page, 'Viewer desktop');
    const url = page.url();
    const first = chips.nth(0);
    // The chip is still a link to the file (for a middle click or a long press), marked as the viewer's.
    await expect(first).toHaveAttribute('href', `/api/uploads/${ids[0]}`);
    await expect(first).toHaveAttribute('target', '_blank');
    await expect(first).toHaveAttribute('rel', 'noreferrer');
    await expect(first).toHaveAttribute('data-viewer', '');
    const top = await scrollToMiddle(first);
    let popups = 0;
    page.on('popup', () => { popups += 1; });

    // Close.
    await first.click();
    const view = dialog(page);
    await expect(view).toBeVisible();
    await expect(view).toHaveAttribute('aria-label', 'first.png');
    await expect(view.getByRole('img', { name: 'first.png' })).toBeVisible();
    await expect(view).toContainText('1 of 3');
    await expect(view.getByRole('button', { name: 'Close' })).toBeFocused();
    expect(page.url()).toBe(url);
    await view.getByRole('button', { name: 'Close' }).click();
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(first).toBeFocused();
    expect(await scrollOf(first)).toBe(top);
    await expect(box).toHaveValue('half-written draft');

    // Escape, after moving through the files with the arrow keys and the buttons.
    await first.click();
    await page.keyboard.press('ArrowRight');
    await expect(view).toContainText('2 of 3');
    await expect(view.getByRole('img', { name: 'second.png' })).toBeVisible();
    await view.getByRole('button', { name: 'Next' }).click();
    await expect(view).toContainText('3 of 3');
    await expect(view.getByRole('button', { name: 'Next' })).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(view).toContainText('2 of 3');
    await page.keyboard.press('Escape');
    await expect(view).toHaveCount(0);
    // Escape went to the viewer, not the app (which goes Home on Escape).
    expect(page.url()).toBe(url);
    expect(await scrollOf(first)).toBe(top);

    // Back (the browser's button or gesture, Android's back).
    await chips.nth(1).click();
    await expect(view).toContainText('2 of 3');
    await page.goBack();
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(box).toHaveValue('half-written draft');
    expect(await scrollOf(first)).toBe(top);
    expect(popups).toBe(0);

    // Back again leaves the screen the usual way: the viewer left nothing extra in the history.
    await page.goBack();
    await expect.poll(() => page.url()).not.toBe(url);
  });

  test('a drag down or a tap beside the image closes it; a short drag springs back', async ({ page }) => {
    const { chips, box } = await sentFiles(page, 'Viewer drag');
    const url = page.url();
    const view = dialog(page);
    const stage = page.getByTestId('viewer-stage');

    await chips.nth(0).click();
    const b = (await stage.boundingBox())!;
    const x = b.x + b.width / 2, y = b.y + b.height / 3;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 40, { steps: 4 });
    await page.mouse.up();
    await expect(view).toBeVisible();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 5, y + 200, { steps: 8 });
    await page.mouse.up();
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);

    // A sideways drag moves to the next file.
    await chips.nth(0).click();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 200, y + 5, { steps: 8 });
    await page.mouse.up();
    await expect(view).toContainText('2 of 3');
    // The turned-to file is in place at once, not sliding back from where the last one was dragged.
    expect(await page.locator('.viewer-frame').evaluate(el => getComputedStyle(el).transform)).toBe('none');

    // A tap on the space beside the image.
    await page.mouse.click(b.x + 20, b.y + b.height - 20);
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(box).toHaveValue('half-written draft');
  });

  test('a file that is not an image shows as a card, opens in a new tab and downloads', async ({ page }) => {
    const { chips, ids } = await sentFiles(page, 'Viewer file');
    const url = page.url();
    await chips.nth(2).click();
    const view = dialog(page);
    await expect(view).toHaveAttribute('aria-label', 'notes.txt');
    await expect(view.locator('.viewer-card')).toContainText('notes.txt');
    await expect(view.locator('.viewer-card')).toContainText('text/plain · 11 B');

    const download = view.getByRole('link', { name: 'Download' });
    await expect(download).toHaveAttribute('href', `/api/uploads/${ids[2]}?download=1`);
    await expect(download).toHaveAttribute('download', 'notes.txt');
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    expect(file.suggestedFilename()).toBe('notes.txt');

    // Open in browser, on the photo before it (a text file is served as an attachment, so its tab would only download).
    await page.keyboard.press('ArrowLeft');
    await expect(view).toHaveAttribute('aria-label', 'second.png');
    const [popup] = await Promise.all([page.waitForEvent('popup'), view.getByRole('button', { name: 'Open in browser' }).click()]);
    await popup.waitForLoadState();
    expect(new URL(popup.url()).pathname).toBe(`/api/uploads/${ids[1]}`);
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await popup.close();
    await expect(view).toBeVisible();
    expect(page.url()).toBe(url);

    // The viewer passes axe.
    const results = await new AxeBuilder({ page }).include('.viewer').analyze();
    expect(results.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id)).toEqual([]);
  });

  test('a link to an upload in a reply opens the viewer with its name', async ({ page }) => {
    const threadId = await newThread(page, 'Viewer reply link');
    const id = await upload(page, threadId, 'chart.png', PNG, 'image/png');
    const taskId = await directTask(page, threadId, `here is [the chart](/api/uploads/${id}) and ![a picture](/api/uploads/${id})`);
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const reply = page.locator('section.pane-task .msg-assistant').last();
    const url = page.url();
    for (const name of ['the chart', 'a picture']) {
      await reply.getByRole('link', { name }).click();
      const view = dialog(page);
      await expect(view).toHaveAttribute('aria-label', 'chart.png');
      await expect(view.getByRole('img', { name: 'chart.png' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(view).toHaveCount(0);
      expect(page.url()).toBe(url);
    }
  });

  test('a photo in the composer opens before it is sent, and stays attached', async ({ page }) => {
    const threadId = await newThread(page, 'Viewer composer');
    await page.goto(`/thread/${threadId}/router`);
    const pane = page.locator('section.pane-router');
    await pane.getByTestId('attach-input').setInputFiles({ name: 'draft.png', mimeType: 'image/png', buffer: PNG });
    const chip = pane.locator('.composer .att-chip');
    await expect(chip).toHaveCount(1);
    await expect(pane.locator('.composer .att-ring')).toHaveCount(0);
    await pane.locator('textarea.composer-input').fill('about this');
    await chip.locator('button.att-open').click();
    const view = dialog(page);
    await expect(view.getByRole('img', { name: 'draft.png' })).toBeVisible();
    // Uploaded already: the browser can open it.
    await expect(view.getByRole('button', { name: 'Open in browser' })).toBeVisible();
    await view.getByRole('button', { name: 'Close' }).click();
    await expect(view).toHaveCount(0);
    await expect(chip).toHaveCount(1);
    await expect(pane.locator('textarea.composer-input')).toHaveValue('about this');
  });
});

test.describe('iOS home-screen app', () => {
  test.use({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
      const w = window as unknown as { shared: unknown[] };
      w.shared = [];
      Object.defineProperty(navigator, 'canShare', { value: (d: ShareData) => !!d.files?.length || !!d.url });
      Object.defineProperty(navigator, 'share', {
        value: async (d: ShareData) => { w.shared.push({ files: d.files?.map(f => [f.name, f.type, f.size]) ?? null, url: d.url ?? null }); },
      });
    });
  });

  test('Share gives the file itself, Open in Safari hands it over, and there is no download', async ({ page }) => {
    const { chips, ids, box } = await sentFiles(page, 'Viewer iOS');
    const url = page.url();
    await chips.nth(0).tap();
    const view = dialog(page);
    await expect(view.getByRole('img', { name: 'first.png' })).toBeVisible();
    await expect(view.getByRole('link', { name: 'Download' })).toHaveCount(0);

    const share = view.getByRole('button', { name: 'Share' });
    await expect(share).toBeEnabled();
    // The file is fetched ahead of the tap; give it a moment, then share.
    await expect.poll(async () => {
      await share.tap();
      return page.evaluate(() => (window as unknown as { shared: { files: unknown }[] }).shared.at(-1)?.files ?? null);
    }).toEqual([['first.png', 'image/png', PNG.length]]);

    // Chromium cannot open x-safari-https://, so after the wait it opens the usual way; the app stays as it was.
    const before = Date.now();
    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 5000 }),
      view.getByRole('button', { name: 'Open in Safari' }).tap(),
    ]);
    expect(Date.now() - before).toBeGreaterThanOrEqual(1000);
    expect(new URL(popup.url()).pathname).toBe(`/api/uploads/${ids[0]}`);
    await popup.close();
    expect(page.url()).toBe(url);

    // After the x-safari navigation, headless Chromium on Linux never acknowledges a touch tap on the page. The Close
    // button's own click is what is under test here, so dispatch it in the page.
    await view.getByRole('button', { name: 'Close' }).dispatchEvent('click');
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(box).toHaveValue('half-written draft');
  });

  test('exporting a thread opens the file in the viewer to share, not a download', async ({ page }) => {
    const threadId = await newThread(page, 'Viewer export');
    const taskId = await directTask(page, threadId, 'something to export');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const url = page.url();
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Export this thread');
    await page.locator('[role="option"][data-id="command:export-thread"]').click();
    // The palette closes once the file is ready, as the viewer opens.
    const view = page.getByRole('dialog', { name: /\.md$/ });
    await expect(view).toHaveAttribute('aria-label', /^viewer-export.*\.md$/i);
    await expect(view.locator('.viewer-card')).toContainText('text/markdown');
    // An object URL never leaves the page: no Open in Safari, and no Download in the iOS app.
    await expect(view.getByRole('button', { name: 'Open in Safari' })).toHaveCount(0);
    await expect(view.getByRole('link', { name: 'Download' })).toHaveCount(0);
    await view.getByRole('button', { name: 'Share' }).tap();
    const shared = await page.evaluate(() => (window as unknown as { shared: { files: [string, string, number][] }[] }).shared.at(-1));
    expect(shared?.files[0]?.[0]).toMatch(/\.md$/);
    expect(shared?.files[0]?.[1]).toBe('text/markdown');
    await view.getByRole('button', { name: 'Close' }).tap();
    await expect(view).toHaveCount(0);
    expect(page.url()).toBe(url);
    expect(downloads).toBe(0);
  });
});
