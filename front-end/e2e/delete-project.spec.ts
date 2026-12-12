import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { CreateProjectResponse } from '@cdk/contract';

/** The project list's row for `title`. Specs share the stub, so rows are found by their title. */
function row(page: Page, title: string) {
  return page.getByRole('region', { name: 'Saved projects' }).getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: title, exact: true }) });
}

async function expectNoAxeViolations(page: Page) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

test('asks before deleting, cancels with Esc and Cancel, then deletes and moves focus to My projects', async ({ page }, testInfo) => {
  const title = 'B39 delete ' + testInfo.project.name + ' ' + Date.now();
  const created = await page.request.post('/api/projects', { data: { title, avenue: 'scorm' } });
  const { project } = await created.json() as CreateProjectResponse;
  await page.goto('/');
  const deleteButton = row(page, title).getByRole('button', { name: 'Delete' });
  const dialog = page.getByRole('dialog', { name: `Delete "${title}"?` });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });

  // Esc cancels, and focus returns to the Delete button.
  await deleteButton.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Its chat, uploaded files and every version are removed from this computer. This can't be undone.");
  await expect(cancel).toBeFocused();
  await expectNoAxeViolations(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(deleteButton).toBeFocused();

  // Cancel, reached from the keyboard, does the same.
  await page.keyboard.press('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(deleteButton).toBeFocused();
  await expect(row(page, title)).toHaveCount(1);

  // Confirming deletes the project, and focus moves to the heading.
  await deleteButton.click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(row(page, title)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'My projects' })).toBeFocused();
  await expectNoAxeViolations(page);

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'My projects' })).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  await page.goto('/?project=' + encodeURIComponent(project.id));
  await expect(page.getByRole('alert')).toHaveText('Unable to open this project. It may be unavailable, or the service could not be reached.');
});

test('says to stop a running request first and deletes nothing, then deletes once the request is stopped', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  const title = 'B39 running ' + testInfo.project.name + ' ' + Date.now();
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill(title);
  await page.getByLabel('What should students learn or do?').fill('[long-step] Create an activity.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Request progress')).toBeVisible();
  const projectUrl = page.url();

  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: `Delete "${title}"?` });
  await row(page, title).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('A request is running for this project. Open the project and select Stop request, then delete it.');
  await expect(dialog).toBeVisible();
  await expectNoAxeViolations(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(page, title)).toHaveCount(1);

  await page.goto(projectUrl);
  await page.getByRole('button', { name: 'Stop request' }).click();
  await expect(page.getByLabel('Conversation history').getByText('Request stopped.', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'My projects', exact: true }).click();
  await row(page, title).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete project' }).click();
  await expect(row(page, title)).toHaveCount(0);
});
