import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { directTask, machinesOnline, newThread } from './helpers.ts';

// The companion cat (plan 6 D12, HANDOFF-B §6): on Desktop in the sidebar's COMPANION view (large: 120–200 px with the
// window height), on Wide in the empty task group (200 px), driven by what every task and router is doing. Never on
// Compact or Medium, which must not
// even download three.js or the model. WebGL in headless Chromium comes from SwiftShader.
// The cat reads global state, so each test first settles everything other tests left running.

// The model is not in the repo (src/companion/model.ts): without one the app has no cat, so there is nothing to test.
test.skip(!existsSync(new URL('../public/companion/cat.glb', import.meta.url)), 'no companion model installed');

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } });

const LAZY = /\/companion\/cat\.glb|\/assets\/companion-[^/]*\.js/;
const BUSY = new Set(['starting', 'working', 'waiting']);

/** Denies every open approval and stops every busy task, until nothing runs anywhere. */
async function settle(page: Page): Promise<void> {
  await expect.poll(async () => {
    const pending = (await (await page.request.get('/api/approvals?state=pending')).json()) as { id: string }[];
    for (const a of pending) await page.request.post(`/api/approvals/${a.id}`, { data: { decision: 'deny' } });
    const tasks = (await (await page.request.get('/api/tasks')).json()) as { id: string; state: string }[];
    const busy = tasks.filter(t => BUSY.has(t.state));
    for (const t of busy) await page.request.post(`/api/tasks/${t.id}/stop`);
    const threads = (await (await page.request.get('/api/threads')).json()) as { routerState: string }[];
    return pending.length + busy.length + threads.filter(t => t.routerState === 'working' || t.routerState === 'starting').length;
  }, { timeout: 30_000 }).toBe(0);
}

async function expectCat(page: Page, mood: string, clip: string | RegExp, caption: [string | RegExp, string | RegExp]): Promise<void> {
  const cat = page.locator('.companion');
  await expect(cat).toHaveCount(1);
  await expect(cat).toHaveAttribute('data-companion-state', mood);
  await expect(cat).toHaveAttribute('data-clip', clip);
  await expect(cat.locator('.companion-line1')).toHaveText(caption[0]);
  await expect(cat.locator('.companion-line2')).toHaveText(caption[1]);
}

const SIZES = [
  // Desktop: clamp(120px, 22vh, 200px) of a 900 px window is 198 px.
  { name: 'Desktop', width: 1440, height: 900, where: '[data-view="companion"] .companion-slot', px: 198 },
  { name: 'Wide', width: 951, height: 620, where: '.group-empty .companion-slot', px: 200 },
];

for (const size of SIZES) {
  test.describe(`the cat on ${size.name} (${size.width}×${size.height})`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test('asleep with nothing running, then thinking along with a working task, then a finished turn', async ({ page }) => {
      const lazy: string[] = [];
      page.on('request', r => { if (LAZY.test(new URL(r.url()).pathname)) lazy.push(r.url()); });
      await settle(page);
      const empty = await newThread(page, `Cat watching (${size.name})`);
      const work = await newThread(page, `Cat work (${size.name})`);
      await page.goto(`/thread/${empty}`);
      await machinesOnline(page);

      await expect(page.locator(size.where)).toBeVisible();
      if (size.name === 'Wide') await expect(page.locator('.group-empty p')).toHaveText('No tasks yet. Ask the router, or start with @mac or @pc.');
      await expectCat(page, 'asleep', 'Sleep', ['Asleep', 'Nothing running']);
      const box = await page.locator('.companion-stage').boundingBox();
      expect(box?.width).toBe(size.px);
      expect(box?.height).toBe(size.px);
      await expect(page.locator('.companion')).toHaveAttribute('data-companion-ready', 'true');
      await expect(page.getByRole('button', { name: 'Give a treat' })).toBeVisible();
      expect(lazy.some(u => u.includes('/companion/cat.glb'))).toBe(true);

      const release = join(mkdtempSync(join(tmpdir(), 'sb-cat-')), 'release');
      await directTask(page, work, `hold ${release}`);
      await expectCat(page, 'working', 'Think', ['Thinking along', '1 task working']);

      writeFileSync(release, 'go');
      await expectCat(page, 'done', 'Happy', ['Turn done', /^hold /]);
      await expectCat(page, 'idle', 'Idle', ['Resting', 'Nothing running']);
    });

    test('ears up for an approval', async ({ page }) => {
      await settle(page);
      const empty = await newThread(page, `Cat watching (${size.name})`);
      const work = await newThread(page, `Cat approval (${size.name})`);
      await page.goto(`/thread/${empty}`);
      await machinesOnline(page);
      await expectCat(page, 'asleep', 'Sleep', ['Asleep', 'Nothing running']);

      await directTask(page, work, 'tool Bash {"command":"echo cat"}');
      await expectCat(page, 'alert', 'Alert', ['Ears up', '1 thing needs you']);
      await settle(page);
    });
  });
}

test.describe('the cat and a working router (Desktop)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('thinks along while only the router works', async ({ page }) => {
    await settle(page);
    const thread = await newThread(page, 'Cat and the router');
    await page.goto(`/thread/${thread}`);
    await machinesOnline(page);
    await expectCat(page, 'asleep', 'Sleep', ['Asleep', 'Nothing running']);
    const res = await page.request.post(`/api/threads/${thread}/messages`, { data: { text: 'slow 120' } });
    expect(res.ok()).toBe(true);
    await expectCat(page, 'working', 'Think', ['Thinking along', 'Router working']);
    await page.request.post(`/api/threads/${thread}/router/stop`);
  });

  test('collapsing the COMPANION view unmounts the cat; opening it brings him back', async ({ page }) => {
    await settle(page);
    await page.goto('/');
    await machinesOnline(page);
    await expect(page.locator('.companion')).toHaveCount(1);
    const head = page.locator('[data-view="companion"] .sideview-head');
    await head.click();
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.companion')).toHaveCount(0);
    await head.click();
    await expect(page.locator('.companion')).toHaveCount(1);
  });
});

// After a deploy the old build's chunk is gone (404). page.route only sees the page's own requests, so the service
// worker is blocked here.
test.describe('the cat when its files fail to load (Desktop)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });

  test('a lost chunk says Switchboard updated and offers Reload', async ({ page }) => {
    await page.route(/\/assets\/companion-[^/]*\.js$/, r => r.fulfill({ status: 404, body: 'gone' }));
    await page.goto('/');
    await machinesOnline(page);
    const cat = page.locator('.companion');
    await expect(cat.locator('.companion-unavailable')).toHaveText('Switchboard updated');
    await expect(cat.getByRole('button', { name: 'Switchboard updated: reload' })).toBeVisible();
    await expect(cat.getByRole('button', { name: 'Give a treat' })).toHaveCount(0);
  });

  test('a missing model before any update stays quiet, with no Reload', async ({ page }) => {
    await page.route('**/companion/cat.glb', r => r.fulfill({ status: 404, body: 'gone' }));
    await page.goto('/');
    await machinesOnline(page);
    const cat = page.locator('.companion');
    await expect(cat.locator('.companion-unavailable')).toHaveText('The cat couldn’t load');
    await expect(cat.getByRole('button', { name: /reload/i })).toHaveCount(0);
  });
});

// 932×430 is an iPhone in landscape: Wide and Short, so no cat (the open Duo at 951×620 keeps him).
for (const phone of [{ width: 375, height: 812 }, { width: 669, height: 902 }, { width: 932, height: 430 }]) {
  test.describe(`no cat at ${phone.width}×${phone.height}`, () => {
    test.use({ viewport: phone, hasTouch: true, isMobile: true });

    test('never shows, and never downloads three.js or the model', async ({ page }) => {
      const lazy: string[] = [];
      page.on('request', r => { if (LAZY.test(new URL(r.url()).pathname)) lazy.push(r.url()); });
      await settle(page);
      const thread = await newThread(page, `No cat ${phone.width}`);
      await directTask(page, thread, 'tool Bash {"command":"echo phone"}');
      await page.goto('/');
      await expect(page.getByText(`No cat ${phone.width}`).first()).toBeVisible();
      await page.goto(`/thread/${thread}`);
      await expect(page.getByRole('tab').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.companion, [data-slot="companion"]')).toHaveCount(0);
      // A thread with no tasks: on Wide the empty task group is where the cat would sit.
      const empty = await newThread(page, `No cat, no tasks ${phone.width}`);
      await page.goto(`/thread/${empty}`);
      await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page.locator('.companion, [data-slot="companion"]')).toHaveCount(0);
      expect(lazy).toEqual([]);
      await settle(page);
    });
  });
}
