import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// The conversation (plan 6, WP3): tool rows with their meta and diff, the approval cards (keys 1 / 2 / 3, Always, No
// with the composer's text as the note, questions and plans), Needs you, a decision made offline, and the composer on
// one row. The fake Claude asks before every tool but Read, Glob and Grep inside the project, and sends Claude Code's
// permission suggestions; an "Always" answer comes back in the tool result as "updatedPermissions: <json>".

/** Sends a message to a task (the next turn) and waits for it to start. */
async function say(page: Page, taskId: string, text: string): Promise<void> {
  const res = await page.request.post(`/api/tasks/${taskId}/messages`, { data: { text } });
  expect(res.ok()).toBe(true);
}

async function pendingFor(page: Page, taskId: string): Promise<{ id: string }> {
  let found: { id: string } | undefined;
  await expect.poll(async () => {
    const list = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string; taskId: string }[];
    found = list.find(a => a.taskId === taskId);
    return !!found;
  }).toBe(true);
  return found!;
}

// Tasks left waiting would hold the pc's task slots for the tests after these: answer whatever is still open.
test.afterEach(async ({ page }) => {
  const open = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string }[];
  for (const a of open) await page.request.post(`/api/approvals/${a.id}`, { data: { decision: 'deny' } });
});

/**
 * The wait before the first output and the reply streaming in (the fake Claude's `quiet <file>`: silent until the file
 * exists, then 40 "tick " deltas 50 ms apart, then "ticked"): the pane says Thinking, then the text grows in place
 * with the caret, and the stored reply replaces it.
 */
async function thinksThenStreams(pane: Locator, release: string, msg: string): Promise<void> {
  const thinking = pane.getByRole('status').filter({ hasText: 'Thinking…' });
  await expect(thinking).toBeVisible();
  writeFileSync(release, '');
  const stream = pane.locator(`${msg}.streaming`);
  await expect(stream).toContainText('tick tick');
  await expect(thinking).toHaveCount(0);
  const seen = (await stream.textContent())?.length ?? 0;
  await expect.poll(async () => (await stream.textContent({ timeout: 500 }).catch(() => null))?.length ?? Infinity).toBeGreaterThan(seen);
  await expect(stream).toHaveCount(0);
  await expect(pane.locator(msg).last()).toContainText('ticked');
}

const PLAN ='## Move task state into its own column\n\n1. Add a **state** column\n2. Backfill it from `status`\n- then drop the old field';
const QUESTION = { questions: [{ question: 'Which database?', header: 'Database', multiSelect: false, options: [
  { label: 'SQLite', description: 'One file next to the app' }, { label: 'Postgres', description: 'The shared server' }] }] };

/** Goes to another screen inside the app (no reload), as a tap in the tree or a link would, at any window size. */
async function visit(page: Page, path: string): Promise<void> {
  await page.evaluate(p => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await expect(page).toHaveURL(new RegExp(`${path}$`));
}

const TWO = { questions: [QUESTION.questions[0], { question: 'Which colours?', header: 'Colours', multiSelect: true, options: [
  { label: 'Red', description: 'Warm' }, { label: 'Blue', description: 'Cool' }] }] };

/** A task asking `input`, opened: its question card. */
async function askedQuestion(page: Page, title: string, input: unknown): Promise<{ threadId: string; taskId: string; card: Locator }> {
  const threadId = await newThread(page, title);
  const taskId = await directTask(page, threadId, `tool AskUserQuestion ${JSON.stringify(input)}`);
  await pendingFor(page, taskId);
  await page.goto(`/thread/${threadId}/${taskId}`);
  return { threadId, taskId, card: page.locator('section.pane-task').getByRole('region', { name: 'Claude has a question' }) };
}

const storedDrafts = (page: Page) => page.evaluate(() => localStorage.getItem('switchboard.drafts') ?? '');

/** What the fake Claude got as the answers (its AskUserQuestion tool result). */
async function answersSent(page: Page, taskId: string): Promise<string> {
  await taskState(page, taskId, 'idle');
  const row = page.locator('section.pane-task .tool-row').filter({ hasText: 'AskUserQuestion' }).last();
  await row.locator('.tool-head').click();
  return (await row.locator('.tool-body').textContent()) ?? '';
}

/**
 * Unsent picks and typed answers on a question card survive another thread and coming back, the thread's Router tab
 * and back, and a reload, and never show on another question; Answer sends them and the saved draft goes.
 */
async function questionKeepsDraft(page: Page): Promise<void> {
  const otherId = await newThread(page, 'Somewhere else');
  const { threadId, taskId, card } = await askedQuestion(page, 'Unsent answers', TWO);
  const other = card.getByRole('textbox', { name: 'Your own answer to: Which database?' });
  await card.getByRole('radio', { name: /SQLite/ }).check();
  await other.fill('DuckDB');
  await card.getByRole('checkbox', { name: /Blue/ }).check();
  const asLeft = async () => {
    await expect(other).toHaveValue('DuckDB');
    await expect(card.getByRole('radio', { name: /SQLite/ })).toBeChecked();
    await expect(card.getByRole('checkbox', { name: /Blue/ })).toBeChecked();
    await expect(card.getByRole('checkbox', { name: /Red/ })).not.toBeChecked();
  };

  await visit(page, `/thread/${otherId}`);
  await expect(card).toHaveCount(0);
  await page.goBack();
  await asLeft();
  // The thread's Router tab (on a phone the task's pane goes; on a wide screen it can stay beside the Router).
  await visit(page, `/thread/${threadId}`);
  await visit(page, `/thread/${threadId}/${taskId}`);
  await asLeft();
  // Never on another question. (Opening it reloads the app: first give the draft its 300 ms to be saved, as main.tsx
  // saves drafts 300 ms after the last change.)
  await page.waitForTimeout(400);
  const second = await askedQuestion(page, 'Another question', QUESTION);
  await expect(second.card.getByRole('textbox')).toHaveValue('');
  await expect(second.card.getByRole('radio', { name: /SQLite/ })).not.toBeChecked();

  // Across a reload too, like the message box's draft.
  await page.goto(`/thread/${threadId}/${taskId}`);
  await asLeft();

  await card.getByRole('button', { name: 'Answer' }).click();
  await expect(card).toHaveCount(0);
  expect(await answersSent(page, taskId)).toContain('"Which database?":"DuckDB","Which colours?":"Blue"');
  await expect.poll(() => storedDrafts(page)).not.toContain(`question:${taskId}:`);
}

/**
 * Return in the own-answer box: nothing while it is empty or an input method composes, moves to the next question
 * while one is unanswered (never sending half the answers), then answers once, as Answer does, and the draft goes.
 */
async function returnAnswers(page: Page): Promise<void> {
  const { taskId, card } = await askedQuestion(page, 'Return answers', TWO);
  const first = card.getByRole('textbox', { name: 'Your own answer to: Which database?' });
  const last = card.getByRole('textbox', { name: 'Your own answer to: Which colours?' });
  await expect(first).toHaveAttribute('enterkeyhint', 'next');
  await expect(last).toHaveAttribute('enterkeyhint', 'send');
  let posts = 0;
  page.on('request', r => { if (r.method() === 'POST' && r.url().includes('/api/approvals/')) posts++; });

  await first.focus();
  await page.keyboard.press('Enter');
  await expect(first).toBeFocused();
  await first.fill('DuckDB');
  // An input method finishing its text with Return: the box keeps the focus and nothing is sent.
  await first.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await expect(first).toBeFocused();
  // Return with the second question unanswered goes to it, and sends nothing.
  await page.keyboard.press('Enter');
  await expect(card.getByRole('checkbox', { name: /Red/ })).toBeFocused();
  await last.fill('Green');
  await page.waitForTimeout(400);
  expect(await storedDrafts(page)).toContain(`question:${taskId}:`);
  // A double Return sends once.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(card).toHaveCount(0);
  expect(await answersSent(page, taskId)).toContain('"Which database?":"DuckDB","Which colours?":"Green"');
  expect(posts).toBe(1);
  await expect.poll(() => storedDrafts(page)).not.toContain(`question:${taskId}:`);
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a question card keeps unsent answers across threads, tabs and a reload', ({ page }) => questionKeepsDraft(page));
  test('Return in a question\'s own-answer box answers, or moves to the next unanswered question', ({ page }) => returnAnswers(page));

  test('a card whose only suggestion is a mode change has no Always, and 3 does nothing', async ({ page }) => {
    const threadId = await newThread(page, 'Mode only');
    const taskId = await directTask(page, threadId, 'tool ModeOnly {}');
    await page.goto(`/thread/${threadId}/${taskId}`);
    const card = page.locator('section.pane-task').getByRole('region', { name: 'Allow ModeOnly?' });
    await expect(card.getByRole('button', { name: 'Yes' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Always' })).toHaveCount(0);
    await expect(card).not.toContainText('Always =');
    await card.focus();
    await page.keyboard.press('3');
    await page.waitForTimeout(300);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'No' }).click();
    await taskState(page, taskId, 'idle');
  });

  test('keys 1, 2 and 3 answer the only open card; Always reaches Claude and it stops asking', async ({ page }) => {
    const threadId = await newThread(page, 'Keys');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo two"}');
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const task = page.locator('section.pane-task');
    const card = task.getByRole('region', { name: 'Allow Bash to run this?' });
    await expect(card).toContainText('echo two');
    await expect(card.getByRole('button', { name: 'Always' })).toBeVisible();
    await expect(card).toContainText('Always = don’t ask again for echo two in demo.');
    // The row of the call it asks about says so.
    await expect(task.locator('.tool-row[data-status="waiting"]')).toContainText('waiting');

    // Typing in the message box is not an answer.
    const box = task.getByRole('textbox', { name: 'Message to this task' });
    await box.click();
    await page.keyboard.press('2');
    await expect(box).toHaveValue('2');
    await expect(card).toBeVisible();
    await box.fill('');

    // Focus elsewhere: 2 is Yes.
    await page.locator('section.pane-task .breadcrumb').click();
    await page.keyboard.press('2');
    await expect(card).toHaveCount(0);
    await taskState(page, taskId, 'idle');
    await expect(task.locator('.card-closed').last()).toContainText('Approved');

    // 1 is No.
    await say(page, taskId, 'tool Bash {"command":"echo one"}');
    await expect(card).toContainText('echo one');
    await card.focus();
    await page.keyboard.press('1');
    await taskState(page, taskId, 'idle');
    await expect(task.locator('.card-closed').last()).toContainText('Denied');

    // 3 is Always: Claude gets the suggestions back as updatedPermissions, and does not ask again for that command.
    await say(page, taskId, 'tool Bash {"command":"echo three"}');
    await expect(card).toContainText('echo three');
    await page.keyboard.press('3');
    await taskState(page, taskId, 'idle');
    const row = task.locator('.tool-row').filter({ hasText: 'echo three' }).last();
    await row.getByRole('button').first().click();
    await expect(row.locator('.tool-body')).toContainText('updatedPermissions: [{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"echo three"}]');
    const cardsBefore = await task.locator('.card-closed').count();
    await say(page, taskId, 'tool Bash {"command":"echo three"}');
    await expect.poll(async () => task.locator('.tool-row').filter({ hasText: 'echo three' }).count()).toBe(2);
    await taskState(page, taskId, 'idle');
    await expect(task.locator('.tool-row').filter({ hasText: 'echo three' }).last()).toHaveAttribute('data-status', 'done');
    await expect(task.locator('.card-closed')).toHaveCount(cardsBefore);
    await expect(card).toHaveCount(0);
  });

  test('Needs you rows say what each thing needs, without the tool name, and open its tab', async ({ page }) => {
    const threadId = await newThread(page, 'Needs');
    const bash = await directTask(page, threadId, 'tool Bash {"command":"npm run needs"}');
    await pendingFor(page, bash);
    // A second @pc message in the same thread would go to the same task, so the plan gets a thread of its own.
    const other = await newThread(page, 'Needs plan');
    const planTask = await directTask(page, other, `tool ExitPlanMode ${JSON.stringify({ plan: PLAN })}`);
    await pendingFor(page, planTask);

    await page.goto('/');
    const view = page.locator('[data-view="needs"]');
    const run = view.getByRole('button', { name: /Run npm run needs/ });
    await expect(run).toBeVisible();
    await expect(run).not.toContainText('Bash');
    await expect(run).toContainText('pc');
    const review = view.getByRole('button', { name: /Review plan: Move task state into its own column/ });
    await expect(review).toBeVisible();
    await expect(review).not.toContainText('#');

    await review.click();
    await expect(page).toHaveURL(new RegExp(`/thread/${other}/${planTask}$`));
    await expect(page.locator('section.pane-task').getByRole('region', { name: 'Plan ready for review' })).toBeVisible();
    await run.click();
    await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${bash}$`));
    await expect(page.locator('section.pane-task').getByRole('region', { name: 'Allow Bash to run this?' })).toBeVisible();
  });

  test('the router says it is thinking until its reply streams in', async ({ page }) => {
    const release = join(mkdtempSync(join(tmpdir(), 'sb-stream-')), 'release');
    const threadId = await newThread(page, 'Streaming router');
    await page.goto(`/thread/${threadId}`);
    const res = await page.request.post(`/api/threads/${threadId}/messages`, { data: { text: `quiet ${release}` } });
    expect(res.ok()).toBe(true);
    await thinksThenStreams(page.locator('section.pane-router'), release, '.msg-router');
  });

  test('a task says it is thinking until its reply streams in', async ({ page }) => {
    const release = join(mkdtempSync(join(tmpdir(), 'sb-stream-')), 'release');
    const threadId = await newThread(page, 'Streaming task');
    const taskId = await directTask(page, threadId, `quiet ${release}`);
    await page.goto(`/thread/${threadId}/${taskId}`);
    await thinksThenStreams(page.locator('section.pane-task'), release, '.msg-assistant');
    await taskState(page, taskId, 'idle');
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('a question card keeps unsent answers across threads, tabs and a reload', ({ page }) => questionKeepsDraft(page));
  test('Return in a question\'s own-answer box answers, or moves to the next unanswered question', ({ page }) => returnAnswers(page));

  test('tool rows show the name once, the argument, the meta, and the diff of an edit', async ({ page }) => {
    const threadId = await newThread(page, 'Tool rows');
    const taskId = await directTask(page, threadId, 'tool Read {"file_path":"package.json"}');
    await taskState(page, taskId, 'idle');
    await say(page, taskId, 'tool Grep {"pattern":"TODO","output_mode":"content"}');
    await taskState(page, taskId, 'idle');
    await say(page, taskId, 'tool Edit {"file_path":"notes.md","old_string":"one\\ntwo\\nthree","new_string":"one\\n2\\nthree\\nfour"}');
    const edit = await pendingFor(page, taskId);
    await page.request.post(`/api/approvals/${edit.id}`, { data: { decision: 'allow' } });
    await taskState(page, taskId, 'idle');

    await page.goto(`/thread/${threadId}/${taskId}`);
    const task = page.locator('section.pane-task');
    const read = task.locator('.tool-row').filter({ hasText: 'package.json' });
    await expect(read.locator('.tool-name')).toHaveText('Read');
    await expect(read.locator('.tool-arg')).toHaveText('package.json');
    await expect(read.locator('.tool-meta')).toHaveText('1 line');
    await expect(read).toHaveAttribute('data-status', 'done');
    await expect(task.locator('.tool-row').filter({ hasText: 'TODO' }).locator('.tool-meta')).toHaveText('1 match');

    const row = task.locator('.tool-row').filter({ hasText: 'notes.md' });
    await expect(row.locator('.tool-meta')).toHaveText('+2 −1');
    // The name once: no "Edit: notes.md" after it.
    await expect(row.locator('.tool-head')).not.toContainText('Edit:');
    await row.locator('.tool-head').click();
    await expect(row.locator('.tool-head')).toHaveAttribute('aria-expanded', 'true');
    const diff = row.locator('.diff-lines');
    await expect(diff.locator('.diff-del')).toHaveCount(1);
    await expect(diff.locator('.diff-del')).toContainText('two');
    await expect(diff.locator('.diff-del .diff-gutter')).toHaveText('−');
    await expect(diff.locator('.diff-add')).toHaveCount(2);
    await expect(diff.locator('.diff-add').first()).toContainText('2');
    await expect(diff.locator('.diff-same').first()).toContainText('one');
    // Its expanded state survives a tab switch (D5).
    await page.getByRole('tab', { name: 'Router' }).click();
    await page.getByRole('tab', { name: /tool Read/ }).click();
    await expect(task.locator('.tool-row').filter({ hasText: 'notes.md' }).locator('.diff-lines')).toBeVisible();
  });

  test('No sends what is typed in the message box as the note, and clears it', async ({ page }) => {
    const threadId = await newThread(page, 'No with a note');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"npm install"}');
    await pendingFor(page, taskId);
    await page.goto(`/thread/${threadId}/${taskId}`);
    const task = page.locator('section.pane-task');
    const card = task.getByRole('region', { name: 'Allow Bash to run this?' });
    await expect(card).toContainText('Type in the box first to say no with a note.');
    const box = task.getByRole('textbox', { name: 'Message to this task' });
    await box.fill('use pnpm instead');
    await expect(card).toContainText('No sends what you typed in the box as a note.');
    await card.getByRole('button', { name: 'No' }).click();
    await expect(task.locator('.card-closed')).toContainText('Denied: use pnpm instead');
    await expect(box).toHaveValue('');
    await expect(task.locator('.msg-assistant').last()).toContainText('denied: use pnpm instead');
  });

  test('a question: pick an option and answer; a plan: rendered, Ask for changes needs a note, then Approve', async ({ page }) => {
    const threadId = await newThread(page, 'Cards');
    const taskId = await directTask(page, threadId, `tool AskUserQuestion ${JSON.stringify(QUESTION)}`);
    await pendingFor(page, taskId);
    await page.goto(`/thread/${threadId}/${taskId}`);
    const task = page.locator('section.pane-task');
    const question = task.getByRole('region', { name: 'Claude has a question' });
    await expect(question).toContainText('Which database?');
    await expect(question).toContainText('Database');
    await question.getByRole('radio', { name: /Postgres/ }).check();
    await question.getByRole('button', { name: 'Answer' }).click();
    await expect(question).toHaveCount(0);
    await taskState(page, taskId, 'idle');
    const askRow = task.locator('.tool-row').filter({ hasText: 'AskUserQuestion' });
    await askRow.locator('.tool-head').click();
    await expect(askRow.locator('.tool-body')).toContainText('"Which database?":"Postgres"');

    await say(page, taskId, `tool ExitPlanMode ${JSON.stringify({ plan: PLAN })}`);
    const plan = task.getByRole('region', { name: 'Plan ready for review' });
    await expect(plan.getByRole('heading', { name: 'Move task state into its own column' })).toBeVisible();
    await expect(plan.getByRole('listitem')).toHaveCount(3);
    // Rendered, never raw markdown.
    await expect(plan).not.toContainText('**');
    await expect(plan).not.toContainText('##');
    await expect(plan).not.toContainText('`');
    await expect(plan).toContainText('Then carries on in Auto');
    const box = task.getByRole('textbox', { name: 'Message to this task' });
    await plan.getByRole('button', { name: 'Ask for changes' }).click();
    await expect(plan).toContainText('Say what should change in the message box');
    await expect(box).toBeFocused();
    await box.fill('Do it in one migration');
    await plan.getByRole('button', { name: 'Ask for changes' }).click();
    await expect(task.locator('.card-closed').last()).toContainText('Denied: Do it in one migration');
    await expect(box).toHaveValue('');
    await taskState(page, taskId, 'idle');

    await say(page, taskId, `tool ExitPlanMode ${JSON.stringify({ plan: PLAN })}`);
    await plan.getByRole('button', { name: 'Approve plan' }).click();
    await expect(plan).toHaveCount(0);
    await taskState(page, taskId, 'idle');
    await expect(task.locator('.card-closed').last()).toContainText('Approved');
  });

  test('a decision made offline waits, then goes out after the next hello', async ({ page, context }) => {
    const threadId = await newThread(page, 'Offline decision');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo offline"}');
    const approval = await pendingFor(page, taskId);
    // The live connection goes through the test, so the test can drop it (the browser's offline mode leaves an open
    // WebSocket alone).
    let offline = false;
    const sockets: { close: () => Promise<void> }[] = [];
    await page.routeWebSocket(/\/ws$/, ws => {
      if (offline) { void ws.close(); return; }
      ws.connectToServer();
      sockets.push(ws);
    });
    await page.goto(`/thread/${threadId}/${taskId}`);
    await machinesOnline(page);
    const task = page.locator('section.pane-task');
    const card = task.getByRole('region', { name: 'Allow Bash to run this?' });
    await expect(card).toBeVisible();

    offline = true;
    await context.setOffline(true);
    for (const ws of sockets) await ws.close();
    await expect(page.locator('.statusbar').getByRole('button', { name: /Reconnecting/ })).toBeVisible();
    await expect(page.locator('.offline-banner')).toContainText('Offline. Showing what was here at');
    await expect(page.locator('.offline-banner')).toContainText('Approvals send when you’re back.');

    await card.getByRole('button', { name: 'Yes' }).click();
    await expect(card).toContainText('Will send when back online');
    await expect(card.getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
    await expect(card.getByRole('button', { name: 'No' })).toBeDisabled();
    const queued = await page.evaluate(() => localStorage.getItem('switchboard.pendingDecisions'));
    expect(JSON.parse(queued ?? '[]')).toMatchObject([{ approvalId: approval.id, body: { decision: 'allow' } }]);
    // Still pending at the coordinator.
    const still = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string }[];
    expect(still.map(a => a.id)).toContain(approval.id);

    offline = false;
    await context.setOffline(false);
    await expect(page.locator('.statusbar').getByRole('button', { name: /Connected/ })).toBeVisible();
    await expect(card).toHaveCount(0);
    await taskState(page, taskId, 'idle');
    await expect(task.locator('.card-closed').last()).toContainText('Approved');
    await expect(page.locator('.offline-banner')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('switchboard.pendingDecisions'))).toBe('[]');
    expect(await page.evaluate(() => localStorage.getItem('switchboard.lastSync'))).toMatch(/^"\d{4}-/);
  });

  test('both composers fit on one row at 375 px, with 44 px hit areas', async ({ page }) => {
    const threadId = await newThread(page, 'Composer');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo composer"}');
    await pendingFor(page, taskId);
    await page.goto(`/thread/${threadId}/router`);
    await machinesOnline(page);
    const oneRow = async (pane: string, names: (string | RegExp)[]) => {
      const row = page.locator(`section.pane-${pane} .composer-row`);
      const boxes = [];
      for (const name of names) {
        const b = await row.getByRole('button', { name }).boundingBox();
        expect(b, String(name)).not.toBeNull();
        boxes.push(b!);
      }
      for (const b of boxes) {
        expect(b.height).toBeGreaterThanOrEqual(44);
        expect(Math.abs(b.y - boxes[0].y)).toBeLessThanOrEqual(1);
        expect(b.x + b.width).toBeLessThanOrEqual(375);
      }
      // Left to right, no overlap.
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1);
    };
    await oneRow('router', ['@mac', '@pc', 'Bypass mode', /^Model and effort for new tasks/, 'Send']);
    await page.getByRole('tab', { name: /tool Bash/ }).click();
    await oneRow('task', [/Permission mode: Auto/, /^Task model and effort/, 'Stop task', 'Send']);

    // The mode button's menu: Auto (ticked) and Bypass, which asks first.
    await page.getByRole('button', { name: /Permission mode/ }).click();
    const menu = page.getByRole('menu', { name: /Permission mode/ });
    await expect(menu.getByRole('menuitemradio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true');
    await menu.getByRole('menuitemradio', { name: 'Bypass' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Switch to Bypass?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Permission mode: Auto' })).toBeVisible();
  });
});
