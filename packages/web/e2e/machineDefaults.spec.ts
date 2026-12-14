import { expect, test } from '@playwright/test';

// Settings → Defaults → New tasks, per machine: a model and effort for each machine, the value in effect spelled out,
// kept on the coordinator. A free-text model name is checked with the task API's pattern.

test.use({ viewport: { width: 1440, height: 1100 } });

type Defaults = Record<string, { model: string | null; effort: string | null }>;
const stored = async (page: import('@playwright/test').Page) =>
  ((await (await page.request.get('/api/settings')).json()) as { machineDefaults: Defaults }).machineDefaults;

test('sets a default model and effort for one machine, and says what is in effect', async ({ page }) => {
  await page.goto('/settings');
  const names = await page.locator('[aria-label$=" default model"]').evaluateAll(els => els.map(e => e.getAttribute('aria-label')!.replace(' default model', '')));
  expect(names.length).toBeGreaterThan(1);
  const m = names[0]!;
  try {
    const modelRow = page.locator('.set-row').filter({ has: page.getByLabel(`${m} default model`) });
    await expect(modelRow).toContainText("Claude's own default");
    await page.getByLabel(`${m} default model`).selectOption('fable');
    await expect.poll(async () => (await stored(page))[m]?.model).toBe('fable');
    await expect(modelRow).toContainText('Fable (set for this machine)');
    await page.getByLabel(`${m} default effort`).selectOption('high');
    await expect.poll(async () => (await stored(page))[m]?.effort).toBe('high');
    // The other machines are untouched.
    for (const other of names.slice(1)) expect((await stored(page))[other]).toBeUndefined();
    // A full model name: a bad one is refused in the page, a good one is kept.
    await page.getByLabel(`${m} default model`).selectOption({ label: 'Other model name…' });
    const box = page.getByLabel(`${m} model name`);
    await box.fill('Not A Model');
    await box.press('Enter');
    await expect(page.getByRole('alert')).toContainText('letters, digits');
    expect((await stored(page))[m]?.model).toBe('fable');
    await box.fill('claude-opus-5-5');
    await box.press('Enter');
    await expect.poll(async () => (await stored(page))[m]?.model).toBe('claude-opus-5-5');
    await page.reload();
    await expect(page.getByLabel(`${m} default model`)).toHaveValue('claude-opus-5-5');
    await expect(page.getByLabel(`${m} default effort`)).toHaveValue('high');
  } finally {
    await page.request.put('/api/settings', { data: { machineDefaults: { [m]: { model: null, effort: null } } } });
  }
  expect(await stored(page)).toEqual({});
});
