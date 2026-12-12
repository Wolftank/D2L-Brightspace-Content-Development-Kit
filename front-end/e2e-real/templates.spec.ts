import { expect, test } from '@playwright/test';

test('a chosen template starts a project through the real backend with the scripted agent', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Starter template integration');
  await page.getByRole('button', { name: 'Templates', exact: true }).click();
  await page.getByRole('button', { name: 'Practice quiz', exact: true }).click();
  const draft = page.getByLabel('What should students learn or do?');
  await expect(draft).toHaveValue(/\[number\]-question practice quiz/);
  await draft.fill('Create a 3-question practice quiz on cell division for Introduction to Biology. Give feedback on every answer, let students try again, and send the score to the gradebook.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Conversation history')).toContainText('Create a 3-question practice quiz');
  await expect(page.getByRole('button', { name: 'Templates', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Ready to download' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.workspace-eyebrow')).toContainText('SCORM package');
});
