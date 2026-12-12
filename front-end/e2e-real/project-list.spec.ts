import { access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('saved projects survive a fresh browser session on the real back end', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const title = 'F16 real saved project ' + Date.now();
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill(title);
  await page.getByLabel('What should students learn or do?').fill('Create a workplace safety practice set.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ready to download' })).toBeVisible({ timeout: 20_000 });
  const origin = new URL(page.url()).origin;
  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await reopened.goto(origin);
    const link = reopened.getByRole('link', { name: title, exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await expect(reopened.getByLabel('Conversation history')).toContainText('Create a workplace safety practice set.');
    await expect(reopened.getByTitle('Interactive preview of build 1')).toBeVisible({ timeout: 20_000 });
    await reopened.getByLabel('Describe a change').fill('[follow-up] Add two more questions.');
    await reopened.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(reopened.getByText('Version 2', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(reopened.getByTitle('Interactive preview of build 2')).toBeVisible();
    await reopened.getByRole('link', { name: 'My projects', exact: true }).click();
    const row = reopened.getByRole('listitem').filter({ has: reopened.getByRole('link', { name: title, exact: true }) });
    await expect(row).toContainText('Ready · Version 2');
  } finally { await fresh.close(); }
});

test('a renamed project keeps its new title in a fresh browser session and names its download after it', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const stamp = Date.now();
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('F18 real project ' + stamp + ' draft');
  await page.getByLabel('What should students learn or do?').fill('Create a workplace safety practice set.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ready to download' })).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Rename project' }).click();
  await page.getByRole('textbox', { name: 'Project title' }).fill('  F18 real project ' + stamp + ' final  ');
  await page.keyboard.press('Enter');
  const title = 'F18 real project ' + stamp + ' final';
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('article', { name: 'Ready to download' }).getByRole('link', { name: 'Download SCORM package' }).click();
  expect((await downloadEvent).suggestedFilename()).toBe(`f18-real-project-${stamp}-final-v1.zip`);

  const fresh = await browser.newContext();
  try {
    const reopened = await fresh.newPage();
    await reopened.goto(new URL(page.url()).origin);
    const link = reopened.getByRole('link', { name: title, exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await expect(reopened.getByRole('heading', { level: 1 })).toHaveText(title);
  } finally { await fresh.close(); }
});

test('deleting a project removes it from the list, the back end and the data folder, and waits for a running request', async ({ page }) => {
  test.setTimeout(60_000);
  const title = 'B39 real delete ' + Date.now();
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill(title);
  await page.getByLabel('What should students learn or do?').fill('[long-step] Create a workplace safety practice set.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Request progress')).toBeVisible({ timeout: 20_000 });
  const projectUrl = page.url();
  const projectId = new URL(projectUrl).searchParams.get('project')!;
  const projectDir = join(tmpdir(), 'cdk-e2e-real', 'projects', projectId);
  await expect(access(projectDir)).resolves.toBeUndefined();

  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: title, exact: true }) });
  const dialog = page.getByRole('dialog', { name: `Delete "${title}"?` });
  await page.goto('/');
  await row.getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('A request is running for this project. Open the project and select Stop request, then delete it.');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(row).toHaveCount(1);

  await page.goto(projectUrl);
  await page.getByRole('button', { name: 'Stop request' }).click();
  await expect(page.getByLabel('Conversation history').getByText('Request stopped.', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('link', { name: 'My projects', exact: true }).click();
  await row.getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'My projects' })).toBeFocused();

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'My projects' })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(access(projectDir)).rejects.toThrow();
  expect((await page.request.get('/api/projects/' + encodeURIComponent(projectId))).status()).toBe(404);
  await page.goto(projectUrl);
  await expect(page.getByRole('alert')).toHaveText('Unable to open this project. It may be unavailable, or the service could not be reached.');
});
