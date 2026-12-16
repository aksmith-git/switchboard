import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { machinesOnline, newThread, taskState, expandInTree } from './helpers.ts';

// The accessibility pass (plan 6 WP6, HANDOFF-B §8): axe-core on every screen in light and dark, failing on serious
// and critical violations, colour contrast included. A thread is seeded with a permission card, a plan card and a
// finished task, so the cards, the tree's pills and the status bar's bell are all on screen.

const PHONE = { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true } as const;
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;
// A 1×1 PNG, for the composer's attachment chips.
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000002000154a24f5f0000000049454e44ae426082', 'hex');

interface Seeded { threadId: string; bashId: string; planId: string }

// Seeded once for the file: a task waiting on an approval holds one of its machine's task slots, so a seed per test
// would fill them. afterAll answers both approvals, which gives the slots back to the specs that run next.
let seeded: Promise<Seeded> | null = null;

function seed(page: Page): Promise<Seeded> {
  seeded ??= (async () => {
    const threadId = await newThread(page, 'Accessibility checklist');
    const start = async (machine: string, project: string, title: string, prompt: string) => {
      const res = await page.request.post(`/api/threads/${threadId}/tasks`, { data: { machine, project, title, prompt } });
      expect(res.ok()).toBe(true);
      return ((await res.json()) as { id: string }).id;
    };
    const doneId = await start('pc', 'demo', 'Say hello', 'hello there');
    const bashId = await start('pc', 'demo', 'Run the test suite', 'tool Bash {"command":"npm test -- --coverage"}');
    const planId = await start('mac', 'ios', 'Plan the migration', 'tool ExitPlanMode {"plan":"## Move state\\n\\n1. Add a `state` column\\n2. Backfill it"}');
    await taskState(page, doneId, 'idle');
    await taskState(page, bashId, 'waiting');
    await taskState(page, planId, 'waiting');
    return { threadId, bashId, planId };
  })();
  return seeded;
}

test.afterAll(async ({ request }) => {
  if (!seeded) return;
  const { bashId, planId } = await seeded;
  const pending = (await (await request.get('/api/approvals?state=pending')).json()) as { id: string; taskId: string }[];
  for (const a of pending.filter(x => x.taskId === bashId || x.taskId === planId)) {
    await request.post(`/api/approvals/${a.id}`, { data: { decision: 'deny' } });
  }
});

/** Settings with the sections that start folded opened too, and a machine's project list shown. */
async function openAllSettings(page: Page): Promise<void> {
  await page.goto('/settings');
  await machinesOnline(page);
  const settings = page.locator('.page-settings');
  for (const title of ['Status bar', 'Data', 'Keyboard shortcuts', 'About', 'Install']) {
    await settings.getByRole('button', { name: title, exact: true }).click();
    await expect(settings.getByRole('button', { name: title, exact: true })).toHaveAttribute('aria-expanded', 'true');
  }
  await settings.locator('.machine[data-machine="mac"]').getByRole('button', { name: /projects, show/ }).click();
  await expect(settings.locator('.project-list')).toBeVisible();
}


/** Runs axe on the page as it is and fails on serious and critical violations, listing each one. */
async function audit(page: Page): Promise<void> {
  // Let entrances and the live data settle: axe reads computed colours, and a sheet sliding in is half transparent.
  await page.waitForTimeout(400);
  const { violations } = await new AxeBuilder({ page }).analyze();
  const bad = violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
  const lines = bad.flatMap(v => v.nodes.map(n => `${v.id} [${v.impact}] ${n.target.join(' ')}: ${(n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? v.help}`));
  expect(lines, lines.join('\n')).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme}`, () => {
    test.use({ colorScheme: scheme, contextOptions: { reducedMotion: 'reduce' } });

    test.describe('phone', () => {
      test.use(PHONE);

      test('the Threads screen', async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await expect(page.getByRole('tree', { name: 'Threads' })).toBeVisible();
        await expect(page.locator('.overview')).toBeVisible();
        await audit(page);
      });

      test("a machine's popover", async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await page.locator('.statusbar .sb-machine[data-machine="mac"]').tap();
        await expect(page.getByRole('dialog', { name: 'mac stats' })).toBeVisible();
        await audit(page);
      });

      test("a thread's Router tab", async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await expect(page.locator('section.pane-router .task-list')).toBeVisible();
        await audit(page);
      });

      test('a task tab with a permission card', async ({ page }) => {
        const { threadId, bashId } = await seed(page);
        await page.goto(`/thread/${threadId}/${bashId}`);
        await expect(page.getByRole('region', { name: 'Allow Bash to run this?' })).toBeVisible();
        await audit(page);
      });

      test('the Needs you sheet', async ({ page }) => {
        await seed(page);
        await page.goto('/needs');
        await expect(page.getByRole('dialog', { name: 'Needs you' })).toBeVisible();
        await audit(page);
      });

      test('the ⋯ menu, open', async ({ page }) => {
        const { threadId, bashId } = await seed(page);
        await page.goto(`/thread/${threadId}/${bashId}`);
        await page.getByRole('button', { name: 'Thread actions' }).click();
        await expect(page.getByRole('menu', { name: 'Thread actions' })).toBeVisible();
        await audit(page);
      });

      for (const path of ['/sessions', '/import', '/usage', '/settings']) {
        test(`the ${path.slice(1)} screen`, async ({ page }) => {
          await page.goto(path);
          await machinesOnline(page);
          await expect(page.locator('.page-body')).toBeVisible();
          await audit(page);
        });
      }

      test('Settings with every section open', async ({ page }) => {
        await openAllSettings(page);
        await audit(page);
      });

      test('the project picker sheet', async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await machinesOnline(page);
        await page.locator('section.pane-router').getByRole('button', { name: '@mac' }).click();
        await expect(page.getByRole('dialog', { name: 'Project on the mac' })).toBeVisible();
        await audit(page);
      });

      test('the bulk ⋯ menu and the Delete all threads dialog', async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await page.locator('.topbar-threads').getByRole('button', { name: 'Thread list actions' }).click();
        await expect(page.getByRole('menu', { name: 'Thread list actions' })).toBeVisible();
        await audit(page);
        await page.getByRole('menu', { name: 'Thread list actions' }).getByRole('menuitem', { name: 'Delete all threads…' }).click();
        await expect(page.getByRole('alertdialog', { name: /^Delete all/ })).toBeVisible();
        await audit(page);
        await page.keyboard.press('Escape');
      });

      test('the model and effort menu', async ({ page }) => {
        const { threadId, bashId } = await seed(page);
        await page.goto(`/thread/${threadId}/${bashId}`);
        await page.locator('section.pane-task').getByRole('button', { name: /^Task model and effort/ }).click();
        await expect(page.getByRole('menu', { name: 'Task model and effort' })).toBeVisible();
        await audit(page);
      });

      test("a task's slash command menu", async ({ page }) => {
        const { threadId, bashId } = await seed(page);
        await page.goto(`/thread/${threadId}/${bashId}`);
        const input = page.locator('section.pane-task textarea.composer-input');
        await input.fill('/');
        await expect(page.getByRole('listbox', { name: 'Commands' }).locator('.qp-group-label')).toHaveText(['Switchboard', 'Claude', 'Skills and commands']);
        await audit(page);
        await input.fill('/co');
        await audit(page);
        await input.fill('');
      });

      test('the composer with attachment chips', async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        const router = page.locator('section.pane-router');
        await router.getByTestId('attach-input').setInputFiles([
          { name: 'dot.png', mimeType: 'image/png', buffer: PNG },
          { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('a note\n') },
        ]);
        await expect(router.locator('.composer .att-chip')).toHaveCount(2);
        await expect(router.locator('.composer .att-ring')).toHaveCount(0);
        await audit(page);
        for (const name of ['dot.png', 'notes.txt']) await router.getByRole('button', { name: `Remove ${name}` }).tap();
        await expect(router.locator('.composer .att-chip')).toHaveCount(0);
      });
    });

    test.describe('desktop', () => {
      test.use(DESKTOP);

      test("a thread's Router tab", async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await expect(page.locator('section.pane-router .task-list')).toBeVisible();
        await audit(page);
      });

      test('a task tab with a permission card', async ({ page }) => {
        const { threadId, bashId } = await seed(page);
        await page.goto(`/thread/${threadId}/${bashId}`);
        await expect(page.locator('section.pane-task').getByRole('region', { name: 'Allow Bash to run this?' })).toBeVisible();
        await audit(page);
      });

      test('the Ctrl+K palette', async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await machinesOnline(page);
        await page.keyboard.press('Control+k');
        await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
        await audit(page);
        // Every group at once: a thread, a task, a project and a command all match "a".
        await page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox').fill('a');
        await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('group')).toHaveCount(4);
        await audit(page);
      });

      test('the project picker popover and the inline list', async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await machinesOnline(page);
        const router = page.locator('section.pane-router');
        await router.getByRole('button', { name: '@mac' }).click();
        await expect(page.getByRole('dialog', { name: 'Project on the mac' })).toBeVisible();
        await audit(page);
        await page.keyboard.press('Escape');
        await router.getByRole('textbox', { name: 'Message' }).fill('@mac/');
        await expect(router.getByRole('listbox', { name: 'Projects on the mac' })).toBeVisible();
        await audit(page);
        await router.getByRole('textbox', { name: 'Message' }).fill('');
      });

      test("the Router's slash command menu and a command's status line", async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await machinesOnline(page);
        const input = page.locator('section.pane-router textarea.composer-input');
        await input.fill('/');
        await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
        await audit(page);
        await input.fill('/model default');
        await input.press('Enter');
        await expect(page.locator('section.pane-router .composer-status')).toBeVisible();
        await audit(page);
      });

      test('the Archive all threads dialog', async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await page.locator('[data-view="threads"]').getByRole('button', { name: 'Thread list actions' }).click();
        await page.getByRole('menu', { name: 'Thread list actions' }).getByRole('menuitem', { name: 'Archive all threads…' }).click();
        await expect(page.getByRole('alertdialog', { name: /^Archive/ })).toBeVisible();
        await audit(page);
        await page.keyboard.press('Escape');
      });

      test('the Router model and effort menu', async ({ page }) => {
        const { threadId } = await seed(page);
        await page.goto(`/thread/${threadId}/router`);
        await page.locator('section.pane-router').getByRole('button', { name: /^Model and effort for new tasks/ }).click();
        await expect(page.getByRole('menu', { name: 'Model and effort for new tasks' })).toBeVisible();
        await audit(page);
      });

      test('Settings with every section open', async ({ page }) => {
        await openAllSettings(page);
        await audit(page);
      });

      test('Home', async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await expect(page.locator('.home-machine')).toHaveCount(2);
        await expect(page.locator('#home-running .home-run').first()).toBeVisible();
        await audit(page);
      });

      test("a machine's popover and the spend popover", async ({ page }) => {
        await seed(page);
        await page.goto('/');
        await machinesOnline(page);
        await page.locator('.statusbar .sb-machine[data-machine="pc"]').click();
        await expect(page.getByRole('dialog', { name: 'pc stats' })).toBeVisible();
        await audit(page);
        await page.keyboard.press('Escape');
        await page.locator('.statusbar .sb-spend').click();
        await expect(page.getByRole('dialog', { name: 'Spend' })).toBeVisible();
        await audit(page);
      });

      for (const path of ['/sessions', '/import', '/usage', '/settings']) {
        test(`the ${path.slice(1)} page`, async ({ page }) => {
          await page.goto(path);
          await machinesOnline(page);
          await audit(page);
        });
      }
    });
  });
}

interface Stop { pane: string; name: string; ring: boolean }

/** The focused element: its pane, its name, and whether it shows the 2 px focus ring (on itself, its face or its box). */
async function focused(page: Page): Promise<Stop | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const drawn = (e: Element | null) => {
      if (!e) return false;
      const cs = getComputedStyle(e);
      return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow.includes(' 0px 0px 1px');
    };
    // Chips, Send, Stop and the model pill draw the ring on their face; the composer's text box on the box around it.
    const ring = drawn(el) || drawn(el.querySelector('.chip-face, .send-face, .stop-face, .pill-face')) || drawn(el.closest('.composer-box'));
    return {
      pane: el.closest('section.pane')?.getAttribute('aria-label') ?? '',
      name: el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 40) || '',
      ring,
    };
  });
}

test.describe('desktop keyboard', () => {
  test.use(DESKTOP);

  test('Tab goes rail, sidebar, Router, task, status bar, and every stop shows the focus ring', async ({ page }) => {
    const { threadId, bashId } = await seed(page);
    await expandInTree(page, threadId);
    await page.goto(`/thread/${threadId}/${bashId}`);
    await expect(page.locator('section.pane-task').getByRole('region', { name: 'Allow Bash to run this?' })).toBeVisible();
    await machinesOnline(page);
    // The Tab starting point is inside the task pane after it opens (the card takes the focus for 1 / 2 / 3), so first
    // Tab off the end of the page; the next pass starts at the top.
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      if (!await focused(page)) break;
    }
    const stops: Stop[] = [];
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      const stop = await focused(page);
      if (!stop) break;
      stops.push(stop);
    }
    const order = ['Views', 'Sidebar', 'Router', 'Task', 'Status bar'];
    const panes = stops.map(s => order.indexOf(s.pane));
    expect(panes.every(p => p >= 0), stops.map(s => s.pane).join(', ')).toBe(true);
    expect(panes, 'panes in reading order').toEqual([...panes].sort((a, b) => a - b));
    expect(stops.filter(s => !s.ring).map(s => `${s.pane}: ${s.name}`)).toEqual([]);
    // The things HANDOFF-B §8 names are all reachable: the tree, the tabs, the card's buttons and both composers.
    const names = stops.map(s => s.name);
    for (const want of [/Run the test suite/, /^Router · /, /^1\s*No$/, /^2\s*Yes$/, /^Message$/, /^Message to this task$/]) {
      expect(names.some(n => want.test(n)), `${want} in ${names.join(' | ')}`).toBe(true);
    }
  });
});
