import { expect, test } from '@playwright/test';
import { expectAccessible } from './axe';

test('a signed-out instructor signs in from the Design panel and can send again', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Sign-in');
  await page.getByLabel('What should students learn or do?').fill('[signed-out] Create a quiz');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const chat = page.getByLabel('Conversation history');
  await expect(chat.getByText(/isn't signed in/)).toBeVisible({ timeout: 15_000 });
  await expect(chat.getByRole('button', { name: 'Sign in to Claude' })).toBeVisible();
  const notice = page.getByRole('group', { name: 'Claude sign-in' });
  await expect(notice.getByRole('status')).toHaveText('Sign in to Claude to send requests.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

  await page.reload();
  await expect(notice.getByRole('status')).toHaveText('Sign in to Claude to send requests.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expectAccessible(page, 'signed out');

  await notice.getByRole('button', { name: 'Sign in to Claude' }).click();
  await expect(notice.getByRole('status')).toHaveText('Finish signing in in the browser tab that just opened, then come back here.');
  await expectAccessible(page, 'sign-in started');
  await notice.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Describe a change')).toBeFocused();
});
