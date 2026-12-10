import { expect, test, type Page } from '@playwright/test';
import { newThread } from './helpers.ts';

// The iOS keyboard (keyboardInset.ts). Playwright cannot raise a real keyboard, so WebKit with an iPhone viewport gets
// a stand-in visualViewport that shrinks and pans the way iOS's does. Real devices: docs/notes/live-checks.md.

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });

const KEYBOARD = 336;

async function stubViewport(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const target = new EventTarget();
    const state = { kb: 0, top: 0 };
    const vv = target as EventTarget & { height: number; offsetTop: number };
    Object.defineProperties(vv, {
      height: { get: () => window.innerHeight - state.kb },
      offsetTop: { get: () => state.top },
      width: { get: () => window.innerWidth },
      offsetLeft: { value: 0 }, pageTop: { value: 0 }, pageLeft: { value: 0 }, scale: { value: 1 },
    });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    // open/close change the stand-in; `silent` loses the event, as iOS sometimes does.
    (window as unknown as Record<string, unknown>).__kb = (kb: number, o: { top?: number; silent?: boolean } = {}) => {
      state.kb = kb; state.top = o.top ?? 0;
      if (!o.silent) { vv.dispatchEvent(new Event('resize')); vv.dispatchEvent(new Event('scroll')); }
    };
  });
}
const keyboard = (page: Page, kb: number, o: { top?: number; silent?: boolean } = {}) =>
  page.evaluate(([k, opts]) => (window as unknown as { __kb: (k: number, o: object) => void }).__kb(k, opts), [kb, o] as const);
const inset = (page: Page) => page.evaluate(() => document.documentElement.style.getPropertyValue('--kb-inset'));
const composerBelowView = (page: Page) => page.evaluate(() => {
  const vv = window.visualViewport!;
  const bottoms = ['.composer textarea', '.composer-chips', '.send-btn'].map(s => document.querySelector(s)!.getBoundingClientRect().bottom);
  return Math.max(...bottoms) - (vv.offsetTop + vv.height);
});

async function openRouter(page: Page): Promise<void> {
  await stubViewport(page);
  const id = await newThread(page, 'Keyboard');
  await page.goto(`/thread/${id}/router`);
  await expect(page.locator('.composer textarea')).toBeVisible();
}

test('the composer stays fully above the keyboard when it opens, and the inset returns to 0 when it closes', async ({ page }) => {
  await openRouter(page);
  expect(await composerBelowView(page)).toBeLessThanOrEqual(0);
  await page.locator('.composer textarea').focus();
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
  expect(await composerBelowView(page)).toBeLessThanOrEqual(0);
  await expect(page.locator('html')).toHaveAttribute('data-keyboard', '');
  await keyboard(page, 0);
  await page.locator('.composer textarea').blur();
  await expect.poll(() => inset(page)).toBe('0px');
  await expect(page.locator('html')).not.toHaveAttribute('data-keyboard', '');
});

test('a panned visual viewport (iOS scrolling to the field) still leaves the composer visible', async ({ page }) => {
  await openRouter(page);
  await page.locator('.composer textarea').focus();
  await keyboard(page, KEYBOARD, { top: 120 });
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD - 120}px`);
  expect(await composerBelowView(page)).toBeLessThanOrEqual(0);
});

test('a lost resize event cannot leave the composer raised: blur, pageshow and a re-check all reset it', async ({ page }) => {
  await openRouter(page);
  const box = page.locator('.composer textarea');
  // Keyboard closes without any event, the box still focused: the next signal (pageshow) fixes it.
  await box.focus();
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
  await keyboard(page, 0, { silent: true });
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await expect.poll(() => inset(page)).toBe('0px');
  // Closes without an event and the box blurs: the blur fixes it.
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
  await keyboard(page, 0, { silent: true });
  await box.blur();
  await expect.poll(() => inset(page)).toBe('0px');
  // The viewport still looks shrunk but nothing is focused (stale): zero.
  await keyboard(page, KEYBOARD, { silent: true });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => inset(page)).toBe('0px');
  // Stale state while hidden/shown again.
  await box.focus();
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
  await keyboard(page, 0, { silent: true });
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
  await expect.poll(() => inset(page)).toBe('0px');
});

test('a late keyboard (no event at all after focus) is found by the settle re-checks', async ({ page }) => {
  await openRouter(page);
  await page.locator('.composer textarea').focus();
  await keyboard(page, KEYBOARD, { silent: true });
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
});

test('tapping a machine chip and choosing keeps one focus on the message box, and it stays above the keyboard', async ({ page }) => {
  await openRouter(page);
  await page.locator('.chip-machine').first().tap();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('option').first().tap();
  await expect(page.locator('.composer textarea')).toBeFocused();
  await expect(page.locator('.composer textarea')).toHaveValue(/^@\w+ $/);
  await keyboard(page, KEYBOARD);
  await expect.poll(() => inset(page)).toBe(`${KEYBOARD}px`);
  expect(await composerBelowView(page)).toBeLessThanOrEqual(0);
  // A chip tap while typing must not blur the box.
  await page.locator('.chip-bypass').tap();
  await expect(page.locator('.composer textarea')).toBeFocused();
  await expect(page.locator('.composer textarea')).toHaveValue(/!/);
});

test('without visualViewport the inset stays 0 and nothing breaks', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'visualViewport', { value: null, configurable: true }));
  const id = await newThread(page, 'No vv');
  await page.goto(`/thread/${id}/router`);
  await page.locator('.composer textarea').focus();
  expect(await inset(page)).not.toBe(`${KEYBOARD}px`);
});
