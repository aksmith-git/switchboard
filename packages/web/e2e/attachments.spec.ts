import { expect, test } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 9: attachments. A photo goes to Claude as a block (the fake answers "got: image/png; …" with the whole text,
// the note included), a long text file is saved in the project and the note says it is too long to read at once; the
// chips show in the composer and the transcript. The Router gets the blocks and the note with ids.

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082', 'hex');
const LOG = Buffer.from(Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n'));

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a photo and a long log go to a task: chips, the block and the note', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Attach task');
    const taskId = await directTask(page, threadId, 'hello');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const pane = page.locator('section.pane-task');
    await pane.getByTestId('attach-input').setInputFiles([
      { name: 'dot.png', mimeType: 'image/png', buffer: PNG },
      { name: 'server.log', mimeType: 'text/plain', buffer: LOG },
    ]);
    await expect(pane.locator('.composer .att-chip')).toHaveCount(2);
    await expect(pane.locator('.composer .att-ring')).toHaveCount(0);
    await pane.locator('textarea.composer-input').fill('what are these?');
    await pane.getByRole('button', { name: 'Send', exact: true }).tap();
    await expect(pane.locator('.composer .att-chip')).toHaveCount(0);
    await expect(pane.locator('.msg-user .att-chip')).toHaveCount(2);
    await expect(pane.locator('.msg-user .att-chip a.att-open')).toHaveCount(2);
    await expect(pane).toContainText('got: image/png; what are these?');
    // Saved under a dated name; the note gives its size and lines.
    await expect(pane).toContainText(/\.switchboard\/uploads\/[\d-]+server\.log \(28\.2 KB, 3,000 lines; too long to read at once/);
    await taskState(page, taskId, 'idle');
  });

  test('the Router gets a photo with its id', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Attach router');
    await page.goto(`/thread/${threadId}/router`);
    const pane = page.locator('section.pane-router');
    await pane.getByTestId('attach-input').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PNG });
    await expect(pane.locator('.composer .att-chip')).toHaveCount(1);
    await expect(pane.locator('.composer .att-ring')).toHaveCount(0);
    await pane.getByRole('button', { name: 'Send', exact: true }).tap();
    await expect(pane.locator('.composer .att-chip')).toHaveCount(0);
    await expect(pane.locator('.msg-user .att-chip')).toHaveCount(1);
    await expect(pane).toContainText('got: image/png;');
    await expect(pane).toContainText(/dot\.png \(\d+ B, image\/png, attached above\), id up_[0-9a-f]{16}/);
  });
});
