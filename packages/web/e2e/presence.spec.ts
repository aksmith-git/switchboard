import { expect, test, type Page } from '@playwright/test';
import { machinesOnline } from './helpers.ts';

// Presence for push: the app tells the coordinator over /ws what kind of device it is and when the user uses it (a phone
// or tablet: whenever the app is in front), and Settings → Notifications has the switch that makes the coordinator send
// no pushes while Switchboard is in use on any device.

interface Presence { kind: 'presence'; device: string; endpoint: string | null; active: boolean; away?: boolean }

/** Every presence report the page sends on /ws, from before it loads. */
function presenceReports(page: Page): Presence[] {
  const reports: Presence[] = [];
  page.on('websocket', ws => ws.on('framesent', f => {
    try {
      const m = JSON.parse(String(f.payload)) as { kind?: string };
      if (m.kind === 'presence') reports.push(m as Presence);
    } catch { /* not JSON */ }
  }));
  return reports;
}

test.afterEach(async ({ request }) => {
  await request.put('/api/settings', { data: { quietWhileOnDesktop: true } });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('reports a desktop on connect, then "in use" when the user moves the mouse', async ({ page }) => {
    const reports = presenceReports(page);
    await page.goto('/');
    await machinesOnline(page);
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    expect(reports[0]).toMatchObject({ kind: 'presence', device: 'desktop', endpoint: null });
    await page.mouse.move(200, 200);
    await page.mouse.move(300, 300);
    await expect.poll(() => reports.some(r => r.active)).toBe(true);
    expect(reports.filter(r => r.active)[0]).toEqual({ kind: 'presence', device: 'desktop', endpoint: null, active: true });
    // Moving on at once sends nothing more: at most one "in use" report every 30 s.
    const sent = reports.length;
    await page.mouse.move(400, 400);
    await page.keyboard.press('Shift');
    await page.waitForTimeout(300);
    expect(reports.length).toBe(sent);
  });

  test('Settings: the phone-quiet switch is on by default and saves', async ({ page }) => {
    await page.goto('/settings');
    await machinesOnline(page);
    const name = "Only notify me when I'm not using Switchboard";
    const toggle = page.locator('.page-settings').getByRole('switch', { name });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const put = page.waitForRequest(r => r.method() === 'PUT' && new URL(r.url()).pathname === '/api/settings');
    await toggle.click();
    expect(JSON.parse((await put).postData() ?? 'null')).toEqual({ quietWhileOnDesktop: false });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(((await (await page.request.get('/api/settings')).json()) as { quietWhileOnDesktop: boolean }).quietWhileOnDesktop).toBe(false);
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('reports a phone as in use while the app is in front, untouched', async ({ page }) => {
    const reports = presenceReports(page);
    await page.goto('/settings');
    await machinesOnline(page);
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    expect(reports[0]).toMatchObject({ device: 'phone', active: true });
    expect(reports.every(r => r.device === 'phone')).toBe(true);
  });
});

test.describe('tablet', () => {
  // An iPad Air in portrait, touch only (no trackpad).
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

  test('reports a tablet in use while in front, and "away" when the app goes to the background', async ({ page }) => {
    const reports = presenceReports(page);
    await page.goto('/settings');
    await machinesOnline(page);
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    expect(reports[0]).toMatchObject({ device: 'tablet', active: true });
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => reports.at(-1)).toEqual({ kind: 'presence', device: 'tablet', endpoint: null, active: false, away: true });
    expect(reports.every(r => r.device === 'tablet')).toBe(true);
  });
});
