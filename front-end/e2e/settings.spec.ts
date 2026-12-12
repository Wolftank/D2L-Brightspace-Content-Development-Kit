import { expect, test } from '@playwright/test';
import { expectAccessible } from './axe';
import type {
  AgentSettings,
  ModelOption,
  UpdateSettingsRequest,
} from '@cdk/contract';

const models: ModelOption[] = [
  {
    id: 'sonnet',
    name: 'Claude Sonnet',
    description: 'Balanced performance for everyday tasks.',
    efforts: ['low', 'medium', 'high'],
  },
  {
    id: 'opus',
    name: 'Claude Opus',
    description: 'Advanced reasoning for complex tasks.',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'haiku',
    name: 'Claude Haiku',
    description: 'Fast responses for simpler tasks.',
    efforts: [],
  },
];

test('changes settings and retains them after reload', async ({ page }) => {
  let settings: AgentSettings = {
    model: 'sonnet',
    effort: null,
  };

  await page.route('**/api/settings', async route => {
    if (route.request().method() === 'PATCH') {
      const change =
        route.request().postDataJSON() as UpdateSettingsRequest;

      settings = { ...settings, ...change };

      await route.fulfill({
        json: { settings },
      });

      return;
    }

    await route.fulfill({
      json: { settings, models },
    });
  });

  await page.goto('/?new=1');

  const settingsButton = page.getByRole('button', {
    name: 'Settings',
    exact: true,
  });

  await settingsButton.click();

  const dialog = page.getByRole('dialog', {
    name: 'Settings',
  });

  await expect(dialog).toBeVisible();

  const model = dialog.getByLabel('AI model');
  const effort = dialog.getByLabel('Thinking effort');

  await expect(model).toHaveValue('sonnet');
  await expect(effort).toHaveValue('');

  await model.selectOption('opus');

  await expect(dialog.getByRole('status')).toHaveText('Saved');
  await expect(model).toHaveValue('opus');

  await effort.selectOption('max');

  await expect(effort).toHaveValue('max');
  await expect(dialog.getByRole('status')).toHaveText('Saved');

  await expectAccessible(page, 'settings saved');

  await dialog.getByRole('button', { name: 'Close' }).click();

  await expect(settingsButton).toBeFocused();

  await page.reload();
  await settingsButton.click();

  await expect(model).toHaveValue('opus');
  await expect(effort).toHaveValue('max');

  await model.selectOption('haiku');

  await expect(model).toHaveValue('haiku');
  await expect(effort).toHaveValue('');
  await expect(effort.locator('option')).toHaveCount(1);

  await page.keyboard.press('Escape');

  await expect(dialog).not.toBeVisible();
  await expect(settingsButton).toBeFocused();
});

test('keeps previous settings when saving fails', async ({ page }) => {
  await page.route('**/api/settings', async route => {
    if (route.request().method() === 'PATCH') {
      await route.fulfill({
        status: 503,
        json: {
          error: {
            code: 'unavailable',
            message: 'Service unavailable.',
            nextStep: 'try_later',
          },
        },
      });

      return;
    }

    await route.fulfill({
      json: {
        settings: {
          model: 'sonnet',
          effort: 'medium',
        },
        models,
      },
    });
  });

  await page.goto('/?new=1');

  await page.getByRole('button', {
    name: 'Settings',
    exact: true,
  }).click();

  const dialog = page.getByRole('dialog', {
    name: 'Settings',
  });

  const model = dialog.getByLabel('AI model');
  const effort = dialog.getByLabel('Thinking effort');

  await expect(model).toHaveValue('sonnet');

  await model.selectOption('opus');

  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(model).toHaveValue('sonnet');
  await expect(effort).toHaveValue('medium');

  await expectAccessible(page, 'settings save failed');
});

test('shows the current model when available models cannot load', async ({ page }) => {
  await page.route('**/api/settings', route =>
    route.fulfill({
      json: {
        settings: {
          model: 'sonnet',
          effort: null,
        },
        models: [],
      },
    }),
  );

  await page.goto('/?new=1');

  await page.getByRole('button', {
    name: 'Settings',
    exact: true,
  }).click();

  const dialog = page.getByRole('dialog', {
    name: 'Settings',
  });

  const model = dialog.getByLabel('AI model');

  await expect(model).toHaveValue('sonnet');
  await expect(model).toBeDisabled();

  await expect(
    dialog.getByText(
      'Unable to load the available models. Your current model is shown.',
    ),
  ).toBeVisible();

  await expectAccessible(page, 'settings models unavailable');
});