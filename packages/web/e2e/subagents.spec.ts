import AxeBuilder from '@axe-core/playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState, expandInTree, WEB } from './helpers.ts';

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

/**
 * A task whose background subagent ("Check the locks") asks to run a command (the fake Claude's "subagent-asks"), then
 * the task's own work piles up under the request in the transcript (as it did for hours in the bug report), once the
 * approval is waiting.
 */
async function subagentAsks(page: Page, title: string, command: string): Promise<{ threadId: string; taskId: string }> {
  const threadId = await newThread(page, title);
  created.push(threadId);
  const taskId = await directTask(page, threadId, `subagent-asks ${command}`);
  await expect.poll(async () => ((await (await page.request.get('/api/approvals?state=pending')).json()) as { taskId: string }[])
    .filter(a => a.taskId === taskId).length).toBe(1);
  for (let i = 1; i <= 12; i++) {
    const res = await page.request.post(`/api/tasks/${taskId}/messages`, { data: { text: `own work ${i}: the task carries on with its own work` }, headers: WEB });
    expect(res.ok()).toBe(true);
    await expect.poll(async () => ownTurns(page, taskId)).toBe(i);
  }
  return { threadId, taskId };
}

/** How many of the task's own turns ("own work N") have ended. */
async function ownTurns(page: Page, taskId: string): Promise<number> {
  const { events } = (await (await page.request.get(`/api/tasks/${taskId}/events?after=0&limit=500`)).json()) as { events: { body: { type: string; result?: string } }[] };
  return events.filter(e => e.body.type === 'turn_done' && e.body.result?.startsWith('echo: own work')).length;
}

/** The task's open card for the subagent, its caption, and the subagent's row. */
function subagentCard(page: Page) {
  const pane = page.locator('section.pane-task');
  return {
    pane,
    card: pane.getByRole('region', { name: 'Allow Bash to run this?' }),
    from: pane.locator('.approval-from', { hasText: 'Subagent “Check the locks” asks' }),
    row: pane.getByRole('region', { name: 'Subagents' }).getByRole('listitem').filter({ hasText: 'Check the locks' }),
  };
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

test.describe('phone: a subagent waiting for approval', () => {
  test.use({ ...PHONE, contextOptions: { reducedMotion: 'reduce' } });

  test('Needs you lands on the card, which says which subagent asks, and answering it lets the subagent go on', async ({ page }) => {
    const { threadId, taskId } = await subagentAsks(page, 'Subagent asks on the phone', 'ls ~/locks');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const { pane, card, from, row } = subagentCard(page);
    // Scrolled back to the top of the task, then away to the thread's router tab.
    await expect(pane.getByText('echo: own work 12').first()).toBeVisible();
    await pane.locator('.pane-body').evaluate(el => { el.scrollTop = 0; });
    await expect(card).not.toBeInViewport();
    await page.goto(`/thread/${threadId}/router`);

    await page.locator('.statusbar').getByRole('button', { name: /need/ }).click();
    await page.getByRole('dialog', { name: 'Needs you' }).getByRole('button', { name: /Run ls ~\/locks/ }).click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await expect(card).toBeInViewport();
    await expect(from).toBeInViewport();
    await expect(card).toBeFocused();
    // The open card sits after the task's later work, not where it was asked.
    const order = await pane.locator('.conversation > [data-key]').evaluateAll(els => els.map(e => e.textContent ?? ''));
    expect(order.findIndex(t => t.includes('Allow Bash to run this?'))).toBeGreaterThan(order.findLastIndex(t => t.includes('echo: own work 12')));
    // The subagent's row says it waits, and its button shows the card again.
    const ask = row.getByRole('button', { name: /Waiting for your approval/ });
    await expect(ask).toBeVisible();
    await pane.locator('.pane-body').evaluate(el => { el.scrollTop = 0; });
    await expect(card).not.toBeInViewport();
    await ask.click();
    await expect(card).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('phone-subagent-card.png') });
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('phone-subagent-row.png') });
    await audit(page);

    await card.getByRole('button', { name: /Yes/ }).click();
    await expect(pane.getByText('agent allowed', { exact: true }).first()).toBeVisible();
    await expect(ask).toHaveCount(0);
    await expect(pane.locator('.approval-from', { hasText: 'Subagent “Check the locks” asks' })).toHaveCount(1);
    await expect(pane.locator('.card-closed', { hasText: 'Approved' })).toBeVisible();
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

  test('the sidebar\'s Needs you row opens the task on a subagent\'s card', async ({ page }) => {
    const { threadId, taskId } = await subagentAsks(page, 'Subagent asks on the desktop', 'ls ~/desk-locks');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const { pane, card, from, row } = subagentCard(page);
    await expect(pane.getByText('echo: own work 12').first()).toBeVisible();
    await pane.locator('.pane-body').evaluate(el => { el.scrollTop = 0; });
    await page.goto('/');
    const needs = page.locator('[data-view="needs"]').getByRole('button', { name: /Run ls ~\/desk-locks/ });
    await expect(needs).toHaveAttribute('title', /Subagent “Check the locks” asks/);
    await needs.click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    await expect(card).toBeInViewport();
    await expect(from).toBeInViewport();
    await expect(row.getByRole('button', { name: /Waiting for your approval/ })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('desktop-subagent-card.png') });
    await card.getByRole('button', { name: /No/ }).click();
    await expect(pane.getByText('agent denied', { exact: true }).first()).toBeVisible();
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
