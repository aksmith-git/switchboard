import AxeBuilder from '@axe-core/playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState, expandInTree } from './helpers.ts';

// Subagents (TaskInfo.subagents): the fake Claude's "agents <file>" starts two background subagents and ends its turn
// while they run (as Claude Code 2.1.339 does by default); when the file exists one completes and one fails, and Claude
// reports in a turn of its own. "agent <file>" runs one foreground subagent the turn waits for.

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;

const created: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) await request.delete(`/api/threads/${id}?stop=1`);
});

/** A thread with a task running `<word> <file>`, and the function that lets its subagents finish. */
async function agentsTask(page: Page, title: string, word: 'agents' | 'agent'): Promise<{ threadId: string; taskId: string; release: () => void }> {
  const threadId = await newThread(page, title);
  created.push(threadId);
  const file = join(mkdtempSync(join(tmpdir(), 'sb-agents-')), 'release');
  const taskId = await directTask(page, threadId, `${word} ${file}`);
  return { threadId, taskId, release: () => writeFileSync(file, 'go') };
}

async function audit(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const bad = violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
  const lines = bad.flatMap(v => v.nodes.map(n => `${v.id} [${v.impact}] ${n.target.join(' ')}: ${(n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? v.help}`));
  expect(lines, lines.join('\n')).toEqual([]);
}

test.describe('phone', () => {
  test.use({ ...PHONE, contextOptions: { reducedMotion: 'reduce' } });

  test('lists background subagents that run on after the turn, then how each ended', async ({ page }) => {
    const { threadId, taskId, release } = await agentsTask(page, 'Subagents in the background', 'agents');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const list = page.getByRole('region', { name: 'Subagents' });
    // The turn is over, but the task does not read as finished: the list and the breadcrumb say what still runs.
    await expect(list.getByRole('status')).toHaveText('2 still running');
    await expect(page.locator('.breadcrumb .state-label')).toHaveText('Subagents running');
    await expect(page.locator('.breadcrumb .state-label .glyph-spin')).toBeVisible();
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Survey the docs');
    await expect(rows.nth(0)).toContainText('Explore · 2 tools');
    await expect(rows.nth(0)).toContainText('Searching for TODO');
    await expect(rows.nth(1)).toContainText('Running npm test');
    await expect(rows.getByRole('img', { name: 'Running' })).toHaveCount(2);
    // Reduced motion: the spinners stand still.
    await expect(rows.first().locator('.glyph-spin')).toHaveCSS('animation-name', 'none');
    await audit(page);

    release();
    await expect(list.getByRole('status')).toHaveText('1 done · 1 failed');
    await expect(rows.nth(0).getByRole('img', { name: 'Done' })).toBeVisible();
    await expect(rows.nth(0)).toContainText('The docs cover setup and deploys.');
    await expect(rows.nth(1).getByRole('img', { name: 'Failed' })).toBeVisible();
    await expect(rows.nth(1)).toContainText('npm test failed: 2 tests broke.');
    await expect(page.getByText('Subagent “Run the unit tests” failed')).toBeVisible();
    await expect(page.getByText('agents finished')).toBeVisible();
    await expect(page.locator('.breadcrumb .agents-badge')).toHaveCount(0);
    await expect(page.locator('.breadcrumb .state-label')).toHaveText('Done');
    await audit(page);
  });

  test('keeps the working line beside a foreground subagent', async ({ page }) => {
    const { threadId, taskId, release } = await agentsTask(page, 'Subagent in the foreground', 'agent');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const list = page.getByRole('region', { name: 'Subagents' });
    await expect(list.getByRole('status')).toHaveText('1 running');
    await expect(page.locator('.working-line')).toContainText('Delegating');
    await expect(list.getByRole('listitem')).toContainText('Finding *.txt');
    release();
    await expect(list.getByRole('status')).toHaveText('1 done');
    await expect(page.locator('.working-line')).toHaveCount(0);
  });
});

test.describe('phone, dark', () => {
  test.use({ ...PHONE, colorScheme: 'dark', contextOptions: { reducedMotion: 'reduce' } });

  test('the list passes the accessibility checks with running and ended subagents', async ({ page }) => {
    const { threadId, taskId, release } = await agentsTask(page, 'Subagents in the dark', 'agents');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const status = page.getByRole('region', { name: 'Subagents' }).getByRole('status');
    await expect(status).toHaveText('2 still running');
    await audit(page);
    release();
    await expect(status).toHaveText('1 done · 1 failed');
    await audit(page);
  });
});

test.describe('desktop', () => {
  test.use(DESKTOP);

  test('badges a task row with its running subagents until they end', async ({ page }) => {
    const { threadId, taskId, release } = await agentsTask(page, 'Subagent badge', 'agents');
    await taskState(page, taskId, 'idle');
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/${taskId}`);
    const tree = page.getByRole('tree', { name: 'Threads' });
    const badge = tree.getByRole('img', { name: '2 subagents running' });
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('2');
    // The turn is over, but the tab, the task row and the thread row spin instead of showing the done tick.
    await expect(page.locator('.tab[data-tab="' + taskId + '"]').getByRole('img', { name: 'Subagents running', exact: true })).toBeVisible();
    const threadRow = tree.locator('.tree-thread', { hasText: 'Subagent badge' });
    await expect(threadRow.getByRole('img', { name: 'Subagents running', exact: true })).toBeVisible();
    await expect(tree.locator('.tree-task').filter({ has: page.locator('.agents-badge') }).getByRole('img', { name: 'Subagents running', exact: true })).toBeVisible();
    release();
    await expect(badge).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Subagents' }).getByRole('status')).toHaveText('1 done · 1 failed');
    await expect(page.locator('.tab[data-tab="' + taskId + '"]').getByRole('img', { name: 'Done' })).toBeVisible();
    await expect(threadRow.getByRole('img', { name: 'Subagents running', exact: true })).toHaveCount(0);
  });

  test('stopping the task ends the subagents spinner', async ({ page }) => {
    const { threadId, taskId } = await agentsTask(page, 'Subagents stopped', 'agents');
    await taskState(page, taskId, 'idle');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const state = page.locator('.breadcrumb .state-label');
    await expect(state).toHaveText('Subagents running');
    await page.request.post(`/api/tasks/${taskId}/stop`);
    await expect(state).toHaveText('Stopped');
    await expect(page.locator('.tab[data-tab="' + taskId + '"]').getByRole('img', { name: 'Subagents running', exact: true })).toHaveCount(0);
  });
});
