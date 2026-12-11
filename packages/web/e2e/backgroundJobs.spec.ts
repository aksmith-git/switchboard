import AxeBuilder from '@axe-core/playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { directTask, newThread, taskState, expandInTree } from './helpers.ts';

// Background jobs (TaskInfo.backgroundJobs): the fake Claude's "background <file>" runs a Bash in the background and ends its
// turn ("Turn done") while the job runs; when the file exists the job finishes and Claude resumes with a turn of its own.
// The task must read as waiting, not finished: a still hourglass on its tab, its tree row and the pane, with words.

const created: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) await request.delete(`/api/threads/${id}?stop=1`);
});

for (const [name, use] of [
  ['phone', { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true }],
  ['desktop', { viewport: { width: 1440, height: 900 } }],
] as const) {
  test.describe(name, () => {
    test.use(use);

    test('shows a task waiting on a background job on its tab, tree row and pane, until the job finishes', async ({ page }) => {
      const threadId = await newThread(page, `Background job ${name}`);
      created.push(threadId);
      const file = join(mkdtempSync(join(tmpdir(), 'sb-job-')), 'release');
      const taskId = await directTask(page, threadId, `background ${file}`);
      await taskState(page, taskId, 'idle');
      await page.goto(`/thread/${threadId}/${taskId}`);

      const line = page.getByTestId('job-line');
      await expect(line).toContainText('Waiting on a background job');
      await expect(line).toContainText('sleep 60');
      await expect(page.getByText('Turn done')).toBeVisible();
      const label = 'Waiting on a background job';
      await expect(page.getByRole('tab').getByRole('img', { name: label })).toBeVisible();
      if (name === 'desktop') {
        await expandInTree(page, threadId);
        await expect(page.getByRole('tree', { name: 'Threads' }).getByRole('img', { name: label }).first()).toBeVisible();
      }
      // Not a spinner: nothing in the indicator animates.
      expect(await page.getByTestId('job-badge').first().evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);

      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id)).toEqual([]);

      writeFileSync(file, 'go');
      await expect(page.getByTestId('job-badge')).toHaveCount(0);
      await expect(line).toHaveCount(0);
      await expect(page.getByText('finished', { exact: true })).toBeVisible();
    });
  });
}
