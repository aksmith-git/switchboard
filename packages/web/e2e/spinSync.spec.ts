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

// A spinner that is the same element as a still glyph (React reuses the <svg> when a task's state changes) starts when its
// class changes, not when it is added: it must be put in step then too, and again each time it starts.
test('a glyph that becomes a spinner in place, and again after stopping, stays in step with the others', async ({ page }) => {
  await page.goto('/');
  const spread = await page.evaluate(async () => {
    const add = (cls: string) => {
      const el = document.createElement('span');
      el.className = cls;
      document.body.append(el);
      return el;
    };
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    const phase = (el: Element, t: number) => {
      const a = el.getAnimations()[0]!;
      return Math.round(((((t - (a.startTime as number)) - (a.effect!.getTiming().delay as number)) % 1000) + 1000) % 1000);
    };
    const first = add('spinner');
    const reused = add('glyph');
    await wait(173);
    reused.className = 'glyph glyph-spin'; // the state became working
    await wait(211);
    reused.className = 'glyph'; // finished
    await wait(97);
    reused.className = 'glyph glyph-spin'; // working again
    const second = add('spinner');
    await wait(60);
    const t = document.timeline.currentTime as number;
    const phases = [first, reused, second].map(el => phase(el, t));
    const s = Math.max(...phases) - Math.min(...phases);
    return Math.min(s, 1000 - s);
  });
  expect(spread).toBeLessThanOrEqual(30);
});
