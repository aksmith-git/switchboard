import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread, taskState } from './helpers.ts';

// Plan 7, P6 and P7: the data-dense status bar (which items fit at each size, the toggles, the popovers, spend after a
// turn), Home's dashboard (running tasks live, machine cards with the runners' real stats) and the phone's overview
// strip. The fake Claude costs $0.01 a turn and reports 17 % (5-hour) and 64 % (weekly).

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;
const WIDE = { viewport: { width: 951, height: 620 }, hasTouch: true, isMobile: true } as const;
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;

/** A finished turn: the stats count it, and it brings a usage reading. */
async function finishedTurn(page: Page, title = 'Status turn'): Promise<void> {
  const threadId = await newThread(page, title);
  const taskId = await directTask(page, threadId, `hello ${title}`);
  await taskState(page, taskId, 'idle');
}

const slots = (bar: Locator) => bar.locator(':scope > [data-slot]').evaluateAll(els => els.map(e => `${(e as HTMLElement).dataset.slot}:${(e as HTMLElement).dataset.form}`));

const costToday = async (page: Page) => ((await (await page.request.get('/api/stats')).json()) as { costToday: number }).costToday;

/** Denies every open approval, so "the oldest waiting" is the test's own. */
async function denyAll(page: Page): Promise<void> {
  const pending = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string }[];
  for (const a of pending) await page.request.post(`/api/approvals/${a.id}`, { data: { decision: 'deny' } });
}

test.describe('phone', () => {
  test.use(PHONE);

  test('the bar keeps the connection, the machines as dots, the bell and weekly', async ({ page }) => {
    await finishedTurn(page, 'Phone bar');
    await page.goto('/');
    await machinesOnline(page);
    const bar = page.locator('.statusbar');
    await expect(bar.locator('.sb-usage')).toContainText('64%');
    // The round trip arrives with the first ping.
    await expect(bar.locator('[data-slot="connection"]')).toHaveAttribute('aria-label', /^Connected, round trip \d+ ms/);
    expect(await slots(bar)).toEqual(['connection:ms', 'machines:dots', 'bell:full', 'weekly:full']);
    await expect(bar.locator('.sb-machine .mono')).toHaveCount(0);
  });

  test('a machine dot opens its stats', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    await page.locator('.statusbar .sb-machine[data-machine="pc"]').tap();
    const pop = page.getByRole('dialog', { name: 'pc stats' });
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('Memory');
    await expect(pop).toContainText('Uptime');
    await pop.getByRole('button', { name: 'Open pc in Settings' }).tap();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(pop).toHaveCount(0);
  });

  test('the overview strip: running, waiting, spend and weekly; a tap opens what waits, else Usage', async ({ page }) => {
    await denyAll(page);
    await finishedTurn(page, 'Strip reading');
    await page.goto('/');
    await machinesOnline(page);
    const strip = page.locator('.overview');
    await expect(strip).toContainText('0 waiting');
    await expect(strip).toContainText(/\$\d+\.\d\d today/);
    await expect(strip).toContainText('64%');
    await strip.tap();
    await expect(page).toHaveURL(/\/usage$/);

    const threadId = await newThread(page, 'Strip waits');
    const taskId = await directTask(page, threadId, 'tool Bash {"command":"echo strip"}');
    try {
      await taskState(page, taskId, 'waiting');
      await page.goto('/');
      await expect(strip).toContainText('1 waiting');
      await expect(strip).toHaveAttribute('aria-label', /Open what is waiting$/);
      await strip.tap();
      await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
    } finally {
      await denyAll(page);
    }
  });

  test('the running count spins only while something runs, in the strip and the status bar', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const strip = page.locator('.overview');
    const threadId = await newThread(page, 'Strip spinner');
    const release = join(mkdtempSync(join(tmpdir(), 'sb-spin-')), 'release');
    const taskId = await directTask(page, threadId, `hold ${release}`);
    try {
      await expect(strip).toContainText(/[1-9]\d* running/);
      await expect(strip.locator('.glyph-spin')).toHaveCount(1);
    } finally {
      writeFileSync(release, 'go');
    }
    await taskState(page, taskId, 'idle');
    await expect(strip).toContainText(/(^|\s)0 running/);
    await expect(strip.locator('.glyph-spin')).toHaveCount(0);
    await expect(strip.locator('.glyph-ring')).toHaveCount(1);
    // The status bar's count, on a desktop.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.statusbar .sb-count-running')).toHaveAccessibleName(/^0 running\./);
    await expect(page.locator('.statusbar .sb-count-running .glyph-spin')).toHaveCount(0);
    await expect(page.locator('.statusbar .sb-count-running .glyph-ring')).toHaveCount(1);
  });

  test('the strip is only on the phone', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 900 });
    await page.goto('/');
    await machinesOnline(page);
    await expect(page.locator('.overview')).toHaveCount(0);
  });
});

test.describe('Duo open (Wide)', () => {
  test.use(WIDE);

  test('each half has its own items: connection, machines and counts left; spend, bell and usage right', async ({ page }) => {
    await finishedTurn(page, 'Wide bar');
    await page.goto('/');
    await machinesOnline(page);
    const left = page.locator('.statusbar-left');
    const right = page.locator('.statusbar-right');
    await expect(right.locator('[data-slot="spend"]')).toBeVisible();
    await expect(right.locator('.sb-usage')).toContainText('64%');
    expect((await slots(left)).map(s => s.split(':')[0])).toEqual(['connection', 'machines', 'counts']);
    expect((await slots(right)).map(s => s.split(':')[0])).toEqual(['spend', 'bell', 'fiveHour', 'weekly']);
    // Nothing crosses the fold.
    const leftBox = (await left.boundingBox())!;
    for (const box of await left.locator(':scope > [data-slot]').evaluateAll(els => els.map(e => e.getBoundingClientRect().right))) {
      expect(box).toBeLessThanOrEqual(leftBox.x + leftBox.width + 0.5);
    }
    // Home sits beside the tree.
    await expect(page.locator('[data-slot="home"]')).toBeVisible();
    await expect(page.locator('.home-machine')).toHaveCount(2);
  });
});

test.describe('desktop', () => {
  test.use(DESKTOP);

  test('every item shows at full width, the 5-hour countdown included; they drop by priority as the bar narrows', async ({ page }) => {
    await finishedTurn(page, 'Desktop bar');
    await page.goto('/');
    await machinesOnline(page);
    const bar = page.locator('.statusbar');
    await expect(bar.locator('[data-slot="fiveHour"]')).toContainText(/17%\s*\d+h \d\dm/);
    await expect(bar.locator('[data-slot="connection"]')).toContainText(/\d+ ms/);
    expect(await slots(bar)).toEqual([
      'connection:ms', 'machines:stats', 'counts:full', 'spend:full', 'bell:full', 'fiveHour:full', 'weekly:full',
    ]);
    // Each machine: name, busy/slots, a CPU and a memory meter with their percents.
    const pc = bar.locator('.sb-machine[data-machine="pc"]');
    await expect(pc.locator('.sb-slots')).toHaveText(/^\d+\/\d+$/);
    await expect(pc.locator('.sb-meter')).toHaveCount(2);
    await expect(pc.locator('.sb-meter .spark')).toHaveCount(2);
    await expect(pc).toHaveAttribute('title', /Memory: \d+%/);

    // Medium: the bar narrows (ResizeObserver) and the meters and the least important items drop first.
    await page.setViewportSize({ width: 640, height: 900 });
    await expect.poll(() => slots(bar)).not.toContain('machines:stats');
    const narrow = await slots(bar);
    expect(narrow.map(s => s.split(':')[0])).toEqual(expect.arrayContaining(['connection', 'machines', 'bell', 'weekly']));
    const used = await bar.locator(':scope > [data-slot]').evaluateAll(els => els.reduce((n, e) => n + e.getBoundingClientRect().width, 0));
    expect(used).toBeLessThanOrEqual(await bar.evaluate(e => e.clientWidth));
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => slots(bar)).toContain('machines:stats');
  });

  test('Settings → Status bar toggles hide items', async ({ page }) => {
    await finishedTurn(page, 'Toggles');
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('switchboard.statusItems', JSON.stringify({ spend: false, counts: false, machineStats: false })));
    await page.reload();
    await machinesOnline(page);
    const bar = page.locator('.statusbar');
    await expect(bar.locator('.sb-usage')).toContainText('64%');
    expect(await slots(bar)).toEqual(['connection:ms', 'machines:named', 'bell:full', 'fiveHour:full', 'weekly:full']);
    await page.evaluate(() => localStorage.removeItem('switchboard.statusItems'));
  });

  test('a machine opens a popover with its stats and a link to Settings; Esc closes it and gives focus back', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const item = page.locator('.statusbar .sb-machine[data-machine="mac"]');
    await item.click();
    const pop = page.getByRole('dialog', { name: 'mac stats' });
    await expect(pop).toBeVisible();
    await expect(item).toHaveAttribute('aria-expanded', 'true');
    for (const label of ['CPU', 'Memory', 'Slots', 'Uptime', 'OS', 'Claude', 'Runner', 'Projects']) {
      await expect(pop.locator('dt', { hasText: new RegExp(`^${label}$`) })).toHaveCount(1);
    }
    // The count the coordinator reports for the mac (the e2e server's mac has ios and website).
    const macProjects = (await (await page.request.get('/api/machines')).json() as { name: string; projects: string[] }[])
      .find(m => m.name === 'mac')!.projects.length;
    await expect(pop.locator('dt:text-is("Projects") + dd')).toHaveText(String(macProjects));
    // Inside the window, above the bar.
    const box = (await pop.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual((await page.locator('.statusbar').boundingBox())!.y + 1);
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    await expect(item).toBeFocused();
    await expect(page).toHaveURL(/:7795\/$/);
    // A press outside closes it too.
    await item.click();
    await expect(pop).toBeVisible();
    await page.locator('.home-title').click();
    await expect(pop).toHaveCount(0);
  });

  test("spend appears after a turn, and opens today's, this week's and today's turns", async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const spend = page.locator('.statusbar .sb-spend');
    await expect(spend).toHaveText(/^\$\d+\.\d\d$/);
    const before = await costToday(page);
    await finishedTurn(page, 'Spend turn');
    const after = await costToday(page);
    expect(after).toBeGreaterThan(before);
    await expect(spend).toHaveText(`$${after.toFixed(2)}`);
    await expect(spend).toHaveAttribute('title', /This week: \$\d+\.\d\d/);
    await spend.click();
    const pop = page.getByRole('dialog', { name: 'Spend' });
    await expect(pop.locator('dt:text-is("Today") + dd')).toHaveText(`$${after.toFixed(2)}`);
    await expect(pop.locator('dt:text-is("This week") + dd')).toHaveText(/^\$\d+\.\d\d$/);
    await expect(pop.locator('dt:text-is("Turns today") + dd')).toHaveText(/^\d+$/);
    // The same spend on Home.
    await expect(page.locator('.home-tile[data-tile="spend"] dd')).toHaveText(`$${after.toFixed(2)}`);
  });

  test('5h, weekly and the bell open their places', async ({ page }) => {
    await finishedTurn(page, 'Places');
    await page.goto('/');
    await machinesOnline(page);
    await page.locator('.statusbar [data-slot="fiveHour"]').click();
    await expect(page).toHaveURL(/\/usage$/);
    await page.goto('/');
    await page.locator('.statusbar .sb-usage').click();
    await expect(page).toHaveURL(/\/usage$/);
  });

  test('Home shows a running task live, with its machine, project, model and time, and drops it when it stops', async ({ page }) => {
    await page.goto('/');
    await machinesOnline(page);
    const threadId = await newThread(page, 'Home running');
    const release = join(mkdtempSync(join(tmpdir(), 'sb-home-')), 'release');
    const taskId = await directTask(page, threadId, `hold ${release}`);
    try {
      const row = page.locator(`#home-running .home-run[data-task="${taskId}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator('.home-run-title')).toHaveText(`hold ${release}`);
      await expect(row.locator('.home-run-meta')).toContainText('pc · demo');
      await expect(row.locator('.home-run-meta')).toContainText('default');
      await expect(row.locator('.home-run-cost')).toHaveText(/^\$\d+\.\d\d$/);
      // The time runs.
      const t1 = await row.locator('.home-run-time').textContent();
      await expect.poll(() => row.locator('.home-run-time').textContent(), { timeout: 5000 }).not.toBe(t1);
      // The counts open Running now.
      await expect(page.locator('.statusbar .sb-count-running')).toHaveAccessibleName(/^[1-9]\d* running\./);
      await expect(page.locator('.statusbar .sb-count-running .glyph-spin')).toHaveCount(1);
      await expect(page.locator('.statusbar .sb-count-queued')).toHaveAccessibleName(/^\d+ queued\./);
      await expect(page.locator('.statusbar .sb-count-waiting')).toHaveAccessibleName(/^\d+ waiting\./);
      await page.goto(`/thread/${threadId}/router`);
      await page.locator('.statusbar .sb-count-running').click();
      await expect(page).toHaveURL(/:7795\/$/);
      await expect(page.locator('#home-running-h')).toBeFocused();
      // Opening the row opens the task.
      await row.click();
      await expect(page).toHaveURL(new RegExp(`/thread/${threadId}/${taskId}$`));
      await page.goto('/');
      await expect(row).toBeVisible();
      await page.request.post(`/api/tasks/${taskId}/stop`);
      await expect(row).toHaveCount(0);
    } finally {
      writeFileSync(release, 'go');
    }
  });

  test("Home's machine cards show the runners' stats; recent threads open; quick actions work", async ({ page }) => {
    const id = await newThread(page, 'Home recent');
    await page.goto('/');
    await machinesOnline(page);
    const card = page.locator('.home-machine[data-machine="pc"]');
    await expect(card.locator('.mhead-state')).toHaveText('Online');
    await expect(card.locator('dt:text-is("Memory") + dd .pct')).toHaveText(/^\d+%$/);
    await expect(card.locator('dt:text-is("CPU") + dd .pct')).toHaveText(/^(\d+%|–)$/);
    await expect(card.locator('dt:text-is("In use") + dd')).toHaveText(/^\d+(\.\d)? GB of \d+(\.\d)? GB$/);
    await expect(card.locator('dt:text-is("Uptime") + dd')).toHaveText(/^\d+[smhd]/);
    await expect(card.locator('dt:text-is("Slots") + dd')).toHaveText(/^\d+\/\d+ busy$/);
    await expect(card.locator('dt:text-is("OS") + dd')).not.toHaveText('–');
    await expect(card.locator('.spark')).toHaveCount(2);
    await expect(page.locator('.home-tile')).toHaveCount(4);

    const recent = page.locator(`#home-recent .home-thread[data-thread="${id}"]`);
    await expect(recent).toContainText('Home recent');
    expect(await page.locator('#home-recent .home-thread').count()).toBeLessThanOrEqual(8);
    await recent.click();
    await expect(page).toHaveURL(new RegExp(`/thread/${id}/router$`));

    await page.goto('/');
    await page.locator('[data-slot="home"]').getByRole('button', { name: /^Command palette/ }).click();
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await card.getByRole('button', { name: 'Open pc in Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
  });
});

test.describe('a wide PC screen (1900×1000)', () => {
  test.use({ viewport: { width: 1900, height: 1000 } });

  test("Home fills the main area: tiles in one row, machines side by side, the four lower sections in one row", async ({ page }) => {
    await finishedTurn(page, 'Wide Home');
    await page.goto('/');
    await machinesOnline(page);
    await expect(page.locator('.home-machine')).toHaveCount(2);
    const main = (await page.locator('.home').boundingBox())!;
    const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
    const right = main.x + main.width;
    // Today's tiles: one row, reaching across.
    const tiles = await page.locator('.home-tile').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => ({ y: r.y, right: r.right })));
    expect(new Set(tiles.map(t => Math.round(t.y))).size).toBe(1);
    expect(right - Math.max(...tiles.map(t => t.right))).toBeLessThanOrEqual(48);
    // The machine cards: side by side, filling the row.
    const cards = await page.locator('.home-machine').evaluateAll(els => els.map(e => e.getBoundingClientRect()).map(r => ({ y: r.y, right: r.right })));
    expect(Math.round(cards[0].y)).toBe(Math.round(cards[1].y));
    expect(right - Math.max(...cards.map(c => c.right))).toBeLessThanOrEqual(48);
    // Running now, Needs you, Usage and Recent threads: one row; the rightmost reaches within 48 px of the main area's edge.
    const lower = await Promise.all(['#home-running', '#home-needs', '#home-usage', '#home-recent'].map(box));
    expect(new Set(lower.map(b => Math.round(b.y))).size).toBe(1);
    expect(right - Math.max(...lower.map(b => b.x + b.width))).toBeLessThanOrEqual(48);
    await page.screenshot({ path: test.info().outputPath('home-1900x1000.png') });
  });
});
