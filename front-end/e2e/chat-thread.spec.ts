import { expect, test } from '@playwright/test';
import { expectAccessible } from './axe';

for (const failedFirst of [false, true]) {
  test(`conversation ${failedFirst ? 'recovers from QA failure' : 'refines a ready build'} and restores on reload`, async ({ page }) => {
    await page.goto('/?new=1');
    await page.getByLabel('Project title').fill('Cell division practice');
    await page.getByLabel('What should students learn or do?').fill(`${failedFirst ? '[qa-fail] ' : ''}Create a practice quiz.`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const draft = page.getByLabel('Describe a change');
    await expect(draft).toBeFocused();
    await draft.fill('Make the answer buttons larger.');
    await expect(page.getByRole('button', { name: 'Working…' })).toBeDisabled();
    await expect(page.getByRole('heading', { name: failedFirst ? 'QA needs attention' : 'Ready to download' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await expect(draft).toHaveValue('Make the answer buttons larger.');
    if (failedFirst) await expect(page.getByRole('link', { name: 'Download SCORM package' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Version 2', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Ready to download' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    const thread = page.getByLabel('Conversation history');
    await expect(thread.getByRole('article')).toHaveCount(4);
    await expect(thread.getByRole('article').nth(0)).toContainText('Create a practice quiz.');
    await expect(thread.getByRole('article').nth(2)).toContainText('Make the answer buttons larger.');
    await expect(page.getByTitle('Interactive preview of build 2')).toBeVisible();
    const activity = page.frameLocator('iframe[title="Interactive preview of build 2"]').frameLocator('#activity');
    await activity.getByRole('button', { name: 'Right answer', exact: true }).click();
    await expect(activity.locator('#score')).toHaveText('1 of 3 answered');
    await page.getByRole('button', { name: 'Restart preview' }).click();
    await expect(activity.locator('#score')).toHaveText('0 of 3 answered');
    await page.reload();
    await expect(thread.getByRole('article')).toHaveCount(4);
    await expect(page.getByText('Version 2', { exact: true })).toBeVisible();
    await expect(page.getByTitle('Interactive preview of build 2')).toBeVisible();
    const stored = await page.evaluate(() => new URLSearchParams(location.search).get('project')!);
    await page.evaluate(() => sessionStorage.clear());
    await page.goto('/?project=' + stored);
    await expect(thread.getByRole('article')).toHaveCount(4);
    await expect(page.getByText('Version 2', { exact: true })).toBeVisible();
    await expectAccessible(page, `conversation that ${failedFirst ? 'recovered from QA failure' : 'refined a ready build'}`);
    await page.setViewportSize({ width: 390, height: 844 });
    const chat = await page.getByRole('region', { name: 'Design' }).boundingBox();
    const build = await page.getByRole('region', { name: 'Build' }).boundingBox();
    const preview = await page.getByRole('region', { name: 'Preview · Version 2' }).boundingBox();
    expect(build!.y).toBeGreaterThan(chat!.y + chat!.height);
    expect(preview!.y).toBeGreaterThan(build!.y + build!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('a failed later build retains the last ready preview', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Keep ready preview');
  await page.getByLabel('What should students learn or do?').fill('Create a quiz');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 15000 });
  await expect(page.getByTitle('Interactive preview of build 1')).toBeVisible();
  await page.getByLabel('Describe a change').fill('[qa-fail] Change the activity');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('heading', { name: 'QA needs attention' })).toBeVisible();
  await expect(page.getByTitle('Interactive preview of build 1')).toBeVisible();
});


test('keeps progress in the build panel and distinct agent messages around a tool call', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Separate agent messages');
  await page.getByLabel('What should students learn or do?').fill('[multi-message] Update my activity');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const chat = page.getByRole('region', { name: 'Design' });
  const panel = page.getByRole('region', { name: 'Build' });
  await expect(panel.getByLabel('Request progress')).toBeVisible();
  await expect(chat.getByLabel('Request progress')).toHaveCount(0);
  await expect(panel.getByRole('log', { name: 'Build progress' })).toContainText('Running the QA gate');
  await expect(chat.getByRole('log', { name: 'Build progress' })).toHaveCount(0);
  const thread = page.getByLabel('Conversation history');
  await expect(thread.getByRole('article')).toHaveCount(3);
  await expect(thread.getByRole('article').nth(1)).toContainText('I will update the activity. Then I will check it with the QA gate.');
  await expect(thread.getByRole('article').nth(2)).toContainText('The activity is ready to preview and download.');
  await page.reload();
  await expect(thread.getByRole('article')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 15000 });
  const projectId = await page.evaluate(() => new URLSearchParams(location.search).get('project')!);
  await page.evaluate(() => sessionStorage.clear());
  await page.goto('/?project=' + projectId);
  await expect(thread.getByRole('article')).toHaveCount(3);
  await expect(thread.getByRole('article').nth(1)).toContainText('I will update the activity.');
  await expect(thread.getByRole('article').nth(2)).toContainText('The activity is ready to preview and download.');
});

test('an agent reply shows its markdown as formatted text', async ({ page }) => {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Formatted reply');
  await page.getByLabel('What should students learn or do?').fill('[markdown] Create a practice quiz.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 15000 });
  const reply = page.getByLabel('Conversation history').getByRole('article').last();
  await expect(reply.getByRole('listitem')).toHaveText(['Students can retake it.', 'The best score goes to the gradebook.']);
  await expect(reply.locator('strong')).toHaveText('cell division');
  await expect(reply).toContainText('See the D2L guide (https://community.d2l.com/brightspace) for grading.');
  await expect(reply.getByRole('link')).toHaveCount(0);
  await expect(reply).not.toContainText('**');
  await expectAccessible(page, 'formatted reply');
});
