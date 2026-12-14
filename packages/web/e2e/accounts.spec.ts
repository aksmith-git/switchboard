import { expect, test } from '@playwright/test';

// Settings → Claude accounts: each machine's account as its runner really uses it, and switching it from the app. The
// test runners use the fake claude's `auth` commands: the mac has a saved runner token over a stored sign-in; the pc is
// signed in as work@example.com.

test.use({ viewport: { width: 1440, height: 900 } });

test('shows each machine\'s account, and switches the mac from a saved token to a new sign-in with a pasted code', async ({ page }) => {
  await page.goto('/settings');
  const mac = page.locator('[data-account-machine="mac"]');
  const pc = page.locator('[data-account-machine="pc"]');
  await expect(pc.getByTestId('account-title')).toHaveText('work@example.com');
  await expect(pc).toContainText('Max 5x');
  await expect(mac.getByTestId('account-title')).toHaveText('A saved runner token');
  await expect(mac).toContainText('Stored sign-in, not used: personal@example.com');

  await mac.getByRole('button', { name: 'Switch account…' }).click();
  const link = mac.getByRole('link', { name: 'Open sign-in page' });
  await expect(link).toHaveAttribute('href', 'https://claude.example.com/oauth/authorize?code=true&state=fake');
  await mac.getByLabel('Sign-in code').fill('not-the-code');
  await mac.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(mac.getByRole('alert')).toContainText('did not accept the code');
  // Still on the old account; the refused sign-in is over, so a new one is started.
  await expect(mac.getByTestId('account-title')).toHaveText('A saved runner token');
  await mac.getByRole('button', { name: 'Switch account…' }).click();
  await mac.getByLabel('Sign-in code').fill('good#code');
  await mac.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(mac.getByRole('status')).toContainText('now signed in as team@example.com');
  await mac.getByRole('button', { name: 'OK' }).click();
  await expect(mac.getByTestId('account-title')).toHaveText('team@example.com');
  await expect(mac).toContainText('Team');
  await expect(pc.getByTestId('account-title')).toHaveText('work@example.com');
});
