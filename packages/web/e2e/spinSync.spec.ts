import { expect, test } from '@playwright/test';

// Spinners mounted at different times turn in step (spinSync.ts): same angle at the same instant, both variants.
test('spinners added at different times share one phase', async ({ page }) => {
  await page.goto('/');
  const phases = await page.evaluate(async () => {
    const add = (cls: string) => {
      const el = document.createElement('span');
      el.className = cls;
      document.body.append(el);
      return el;
    };
    const els = [add('spinner')];
    await new Promise(r => setTimeout(r, 137));
    els.push(add('glyph-spin'));
    await new Promise(r => setTimeout(r, 291));
    els.push(add('spinner'));
    await new Promise(r => setTimeout(r, 50));
    const t = document.timeline.currentTime as number;
    return els.map(el => {
      const a = el.getAnimations()[0]!;
      // Phase of this animation at the same timeline instant.
      return Math.round((((t - (a.startTime as number)) + (a.effect!.getTiming().delay as number) * -1) % 1000 + 1000) % 1000);
    });
  });
  expect(phases.length).toBe(3);
  const spread = Math.max(...phases) - Math.min(...phases);
  expect(Math.min(spread, 1000 - spread)).toBeLessThanOrEqual(30);
});
