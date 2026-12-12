import { expect, test } from '@playwright/test';
import { expectAccessible } from './axe';

for (const step of ['send_again', 'smaller_request', 'sign_in', 'try_later', 'wait', 'new_project', 'ask_for_fix']) {
  test(`offers the ${step} recovery step`, async ({ page }) => {
    await page.goto('/?new=1');
    await page.getByLabel('Project title').fill('Error recovery');
    const request = `[${step}] Create a quiz`;
    await page.getByLabel('What should students learn or do?').fill(request);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const chat = page.getByLabel('Conversation history');
    await expect(chat.getByText('The agent stopped before it finished.')).toBeVisible({ timeout: 15000 });
    // The progress log announces the failure, so the conversation does not announce it again.
    await expect(page.getByRole('log', { name: 'Build progress' })).toContainText('The agent stopped before it finished.');
    await expect(chat.getByRole('alert')).toHaveCount(0);
    await expectAccessible(page, `${step} recovery`);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ enabled: step !== 'sign_in' });
    if (step === 'send_again') {
      await chat.getByRole('button', { name: 'Send again' }).click();
      await expect(chat.getByText(request, { exact: true })).toHaveCount(2);
    } else if (step === 'smaller_request') {
      await chat.getByRole('button', { name: 'Try a smaller request' }).click();
      await expect(page.getByLabel('Describe a change')).toHaveValue(request);
      await expect(page.getByLabel('Describe a change')).toBeFocused();
    } else if (step === 'ask_for_fix') {
      await chat.getByRole('button', { name: 'Ask for a fix' }).click();
      await expect(page.getByLabel('Describe a change')).toHaveValue(/Please fix the problems/);
      await expect(page.getByLabel('Describe a change')).toBeFocused();
    } else if (step === 'sign_in') {
      await chat.getByRole('button', { name: 'Sign in to Claude' }).click();
      await expect(page.getByText('Finish signing in in the browser tab that just opened, then come back here.')).toBeVisible();
    } else if (step === 'new_project') {
      await chat.getByRole('button', { name: 'Start a new project' }).click();
      await expect(page.getByLabel('Project title')).toBeEditable();
    } else await expect(chat.getByText(step === 'try_later' ? 'Try again later.' : 'Wait for the current request to finish.')).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/SQLITE_|agent_error|Error:|\bat \S+ \(/);
  });
}

test('retrying a lost stream keeps the draft and recovers progress', async ({ page }) => {
  test.setTimeout(60000);
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Reconnect');
  await page.getByLabel('What should students learn or do?').fill('[drop-lost] Create a quiz');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByLabel('Describe a change').fill('Keep this draft');
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible({ timeout: 40000 });
  await expectAccessible(page, 'connection lost');
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ready to download' })).toBeVisible({ timeout: 15000 });
  await expect(page.getByLabel('Describe a change')).toHaveValue('Keep this draft');
});

test('QA failure offers a fix and preserves an existing draft', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('QA recovery');
  await page.getByLabel('What should students learn or do?').fill('[qa-fail] Create a quiz');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const action = page.getByRole('button', { name: 'Ask for a fix' });
  await expect(action).toBeEnabled({ timeout: 15000 });
  await expectAccessible(page, 'QA failure recovery');
  await action.click();
  await expect(page.getByLabel('Describe a change')).toHaveValue('Please fix the problems reported by the QA check in build 1.');
  await page.getByLabel('Describe a change').fill('Keep my draft');
  await action.click();
  await expect(page.getByLabel('Describe a change')).toHaveValue('Keep my draft');
  await expect(page.getByLabel('Describe a change')).toBeFocused();
});
