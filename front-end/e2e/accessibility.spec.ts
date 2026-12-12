import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, expectReflow } from './axe';

/**
 * F25 (#214): WCAG 2.2 A and AA for the states no feature spec reaches, the
 * reflow and text spacing checks, reduced motion, and focus in and out of the
 * preview. Feature specs scan the states their own flows reach.
 */

/** A stub turn takes about seven seconds from submit to `turn.completed`. */
const TURN_TIMEOUT = 15_000;

test.describe.configure({ mode: 'parallel' });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function fillRequest(page: Page, request: string) {
  await page.goto('/?new=1');
  await page.getByLabel('Project title').fill('Accessibility check');
  await page.getByLabel('What should students learn or do?').fill(request);
}

async function startRequest(page: Page, request: string) {
  await fillRequest(page, request);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Sends a request and waits until its build is ready and previewed. */
async function readyBuild(page: Page) {
  await startRequest(page, 'Create a practice quiz.');
  await expect(page.getByRole('article', { name: 'Ready to download' })).toBeVisible({ timeout: TURN_TIMEOUT });
  await expect(page.getByText('Request complete', { exact: true })).toBeVisible({ timeout: TURN_TIMEOUT });
  await expect(page.getByRole('region', { name: /^Preview · Version/ }).getByRole('status')).toHaveText('Preview ready.', { timeout: TURN_TIMEOUT });
}

/** Answers the project list with two saved projects, and a rename with `renameStatus`. */
async function routeProjects(page: Page, renameStatus = 200) {
  const project = { id: 'p1', title: 'Cell division', ownerId: 'u1', avenue: 'scorm', sessionId: null, createdAt: 1, updatedAt: 1793500000000 };
  await page.route('**/api/projects', (route) => route.fulfill({ json: { items: [
    { project, latestBuild: { id: 'b1', version: 2, status: 'ready', createdAt: 2 } },
    { project: { ...project, id: 'p2', title: 'Earlier activity', avenue: null, updatedAt: 1793400000000 }, latestBuild: null },
  ] } }));
  await page.route('**/api/projects/p1', (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: renameStatus, json: renameStatus === 200 ? { project: { ...project, title: 'Mitosis review' } } : { error: { code: 'unavailable', message: 'Service unavailable.' } } })
    : route.fallback());
}

test.describe('new project page', () => {
  test('empty form', async ({ page }) => {
    await page.goto('/?new=1');
    await expect(page.getByRole('heading', { name: 'Create an activity' })).toBeVisible();
    await expect(page).toHaveTitle('Create an activity · D2L Content Development Kit');
    await expectAccessible(page, 'empty form');
    await expectReflow(page, 'empty form');
  });

  test('a request without a title', async ({ page }) => {
    await page.goto('/?new=1');
    await page.getByLabel('What should students learn or do?').fill('Create a practice quiz.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Enter a project title and a request before building.');
    await expectAccessible(page, 'missing title');
  });

  test('a request the service refuses', async ({ page }) => {
    await page.route('**/api/projects/*/messages', (route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Service unavailable.' } } })
      : route.fallback());
    await startRequest(page, 'Create a practice quiz.');
    await expect(page.getByRole('alert')).toBeVisible();
    await expectAccessible(page, 'send refused');
  });
});

test.describe('a running request', () => {
  test('progress and the working indicator', async ({ page }) => {
    // [long-step] holds the turn for about 20 seconds, so the scans see the running state
    await startRequest(page, '[long-step] Create a practice quiz.');
    const progress = page.getByRole('region', { name: 'Build' }).getByLabel('Request progress');
    await expect(progress).toContainText('Building from the SCORM starter');
    await expect(page.getByRole('log', { name: 'Build progress' })).toBeVisible();
    await expectAccessible(page, 'turn running');
    await expectReflow(page, 'turn running');
    await expect(progress).toBeVisible();
  });

  test('a stop the service refuses', async ({ page }) => {
    await page.route('**/api/turns/*/cancel', (route) => route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Service unavailable.' } } }));
    await startRequest(page, '[long-step] Create a practice quiz.');
    await page.getByRole('button', { name: 'Stop request' }).click();
    await expect(page.getByRole('alert')).toContainText('Unable to stop the request.');
    await expectAccessible(page, 'stop refused');
  });

  test('reconnecting', async ({ page }) => {
    await startRequest(page, '[drop] Create a practice quiz.');
    await expect(page.locator('.connection-notice').getByRole('status')).toHaveText('Reconnecting to your request…');
    await expectAccessible(page, 'reconnecting');
  });

  test('the working indicator does not move when Windows reduces motion', async ({ page }) => {
    await startRequest(page, '[long-step] Create a practice quiz.');
    await expect(page.locator('.working-dot')).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });

  test('the working indicator pulses when motion is allowed', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await startRequest(page, '[long-step] Create a practice quiz.');
    await expect(page.locator('.working-dot')).toBeVisible();
    expect(await page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
  });
});

test.describe('build panel', () => {
  test('build ready', async ({ page }) => {
    await readyBuild(page);
    await expect(page).toHaveTitle('Accessibility check · D2L Content Development Kit');
    await expectAccessible(page, 'build ready');
    await expectReflow(page, 'build ready');

    await page.getByRole('button', { name: 'Add to D2L instructions' }).click();
    await expect(page.getByRole('dialog', { name: 'Add to D2L' })).toBeVisible();
    await expectReflow(page, 'Add to D2L guide');
  });

  test('QA failed', async ({ page }) => {
    await startRequest(page, '[qa-fail] Create a practice quiz.');
    const card = page.getByRole('article', { name: 'QA needs attention' });
    await expect(card).toBeVisible({ timeout: TURN_TIMEOUT });
    await expect(card.getByRole('listitem')).toHaveCount(2);
    await expect(page.getByText('Request complete', { exact: true })).toBeVisible({ timeout: TURN_TIMEOUT });
    await expectAccessible(page, 'QA failed');

    await card.getByText('Details', { exact: true }).first().click();
    await expect(card.locator('details').first()).toHaveAttribute('open');
    await expectAccessible(page, 'QA failed with details open');
    await expectReflow(page, 'QA failed with details open');
  });

  test('a preview that could not open', async ({ page }) => {
    await readyBuild(page);
    await page.route('**:3002/api/builds/*/preview/index.html', (route) => route.fulfill({ status: 404 }));
    await page.getByRole('button', { name: 'Restart preview' }).click();
    await expect(page.getByRole('alert')).toContainText('saved build is unavailable');
    await expectAccessible(page, 'preview unavailable');
  });

  test('focus moves into the preview and back out by keyboard', async ({ page, browserName }) => {
    await readyBuild(page);
    const restart = page.getByRole('button', { name: 'Restart preview' });
    const inPreview = () => page.evaluate(() => document.activeElement?.tagName === 'IFRAME');
    await restart.focus();
    await page.keyboard.press('Tab');
    await expect.poll(inPreview).toBe(true);

    for (let presses = 0; presses < 50 && await inPreview(); presses++) await page.keyboard.press('Shift+Tab');
    await expect(restart).toBeFocused();

    // The preview is the last thing on the page, and past the end of the page headless Firefox
    // returns Tab to the start of the activity instead of the start of the page, so Tab out of
    // the preview is checked in Chromium, the engine the app runs on
    if (browserName !== 'chromium') return;
    await page.keyboard.press('Tab');
    await expect.poll(inPreview).toBe(true);
    for (let presses = 0; presses < 50 && await inPreview(); presses++) await page.keyboard.press('Tab');
    expect(await inPreview(), 'Tab leaves the preview').toBe(false);
  });

  test('a format change the service refuses', async ({ page }) => {
    await readyBuild(page);
    await page.route('**/api/projects/*', (route) => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Service unavailable.' } } })
      : route.fallback());
    const format = page.getByLabel('Format', { exact: true });
    await expect(format).toHaveValue('scorm');
    await format.selectOption('topic');
    await page.getByRole('group', { name: 'Change format' }).getByRole('button', { name: 'Change format' }).click();
    await expect(page.getByRole('alert')).toContainText('Unable to change the format.');
    await expectAccessible(page, 'format change refused');
  });
});

test.describe('errors and recovery', () => {
  test('turn failed', async ({ page }) => {
    await startRequest(page, '[turn-fail] Create a practice quiz.');
    const chat = page.getByLabel('Conversation history');
    await expect(chat).toContainText('The agent stopped before it finished.', { timeout: TURN_TIMEOUT });
    await expect(chat.getByRole('button', { name: 'Send again' })).toBeVisible();
    await expectAccessible(page, 'turn failed');
  });

  test('sign-in next step', async ({ page }) => {
    await startRequest(page, '[sign_in] Create a practice quiz.');
    await expect(page.getByLabel('Conversation history').getByRole('button', { name: 'Sign in to Claude' })).toBeVisible({ timeout: TURN_TIMEOUT });
    await expectAccessible(page, 'sign-in next step');
  });

  test('connection lost', async ({ page }) => {
    await startRequest(page, '[drop-lost] Create a practice quiz.');
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible({ timeout: TURN_TIMEOUT });
    await expectAccessible(page, 'connection lost');
  });
});

test.describe('My projects', () => {
  test('the list', async ({ page }) => {
    await routeProjects(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'My projects' })).toBeVisible();
    await expect(page).toHaveTitle('My projects · D2L Content Development Kit');
    await expectReflow(page, 'project list');
  });

  test('renaming from the list', async ({ page }) => {
    await routeProjects(page);
    await page.goto('/');
    const row = page.getByRole('region', { name: 'Saved projects' }).getByRole('listitem').first();
    await row.getByRole('button', { name: 'Rename project' }).click();
    await expect(row.getByRole('textbox', { name: 'Project title' })).toBeFocused();
    await expectAccessible(page, 'renaming from the list');
    await expectReflow(page, 'renaming from the list');

    await row.getByRole('textbox', { name: 'Project title' }).fill(' ');
    await page.keyboard.press('Enter');
    await expect(row.getByRole('alert')).toHaveText('Enter a title for the project.');
    await expectAccessible(page, 'blank title');
  });

  test('a rename the service refuses', async ({ page }) => {
    await routeProjects(page, 503);
    await page.goto('/');
    const row = page.getByRole('region', { name: 'Saved projects' }).getByRole('listitem').first();
    await row.getByRole('button', { name: 'Rename project' }).click();
    await row.getByRole('textbox', { name: 'Project title' }).fill('Mitosis review');
    await page.keyboard.press('Enter');
    await expect(row.getByRole('alert')).toContainText('Unable to rename the project.');
    await expectAccessible(page, 'rename refused');
  });

  test('a list that could not load', async ({ page }) => {
    await page.route('**/api/projects', (route) => route.abort());
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Unable to load your projects');
    await expectAccessible(page, 'project list failed');
  });
});

test.describe('opening a project', () => {
  test('a project that could not open', async ({ page }) => {
    await page.route('**/api/projects/missing', (route) => route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Service unavailable.' } } }));
    await page.goto('/?project=missing');
    await expect(page.getByRole('alert')).toContainText('Unable to open this project.');
    await expect(page).toHaveTitle('Open project · D2L Content Development Kit');
    await expectAccessible(page, 'project failed to open');
  });

  test('a conversation that could not load', async ({ page }) => {
    const { project } = await (await page.request.post('/api/projects', { data: { title: 'Accessibility check' } })).json();
    await page.route('**/api/projects/*/messages*', (route) => route.request().method() === 'GET'
      ? route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: 'Service unavailable.' } } })
      : route.fallback());
    await page.goto('/?project=' + encodeURIComponent(project.id));
    await expect(page.getByRole('alert')).toHaveText('Unable to load the conversation.');
    await expectAccessible(page, 'conversation failed to load');
  });
});
