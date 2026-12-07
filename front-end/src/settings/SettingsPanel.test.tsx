import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSettings,
  ModelOption,
  UpdateSettingsRequest,
} from '@cdk/contract';
import { SettingsPanel } from './SettingsPanel';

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

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mockSettings(
  initial: AgentSettings = {
    model: 'sonnet',
    effort: null,
  },
  availableModels = models,
) {
  let settings = initial;

  const fetch = vi.fn(
    async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const change = JSON.parse(
          init.body as string,
        ) as UpdateSettingsRequest;

        settings = { ...settings, ...change };

        return Response.json({ settings });
      }

      return Response.json({
        settings,
        models: availableModels,
      });
    },
  );

  vi.stubGlobal('fetch', fetch);

  return fetch;
}

function renderPanel() {
  const onClose = vi.fn();

  render(<SettingsPanel onClose={onClose} />);

  return onClose;
}

describe('SettingsPanel', () => {
  it('loads the current settings and available models', async () => {
    mockSettings();
    renderPanel();

    const model = await screen.findByLabelText('AI model');
    const effort = screen.getByLabelText('Thinking effort');

    expect(model).toHaveValue('sonnet');
    expect(effort).toHaveValue('');

    expect(
      screen.getByRole('option', { name: 'Claude Opus' }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('option', { name: 'Claude Haiku' }),
    ).toBeInTheDocument();

    expect(
      screen.getByText('Changes apply from your next request.'),
    ).toBeInTheDocument();
  });

  it('automatically saves a changed AI model', async () => {
    const fetch = mockSettings();
    renderPanel();

    const model = await screen.findByLabelText('AI model');

    fireEvent.change(model, {
      target: { value: 'opus' },
    });

    await waitFor(() => {
      expect(model).toHaveValue('opus');
      expect(screen.getByRole('status')).toHaveTextContent('Saved');
    });

    expect(fetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          model: 'opus',
          effort: null,
        }),
      }),
    );
  });

  it('automatically saves a changed thinking effort', async () => {
    const fetch = mockSettings();
    renderPanel();

    const effort = await screen.findByLabelText('Thinking effort');

    fireEvent.change(effort, {
      target: { value: 'high' },
    });

    await waitFor(() => {
      expect(effort).toHaveValue('high');
      expect(screen.getByRole('status')).toHaveTextContent('Saved');
    });

    expect(fetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ effort: 'high' }),
      }),
    );
  });

  it('resets unsupported thinking effort to Default', async () => {
    const fetch = mockSettings({
      model: 'opus',
      effort: 'max',
    });

    renderPanel();

    const model = await screen.findByLabelText('AI model');

    fireEvent.change(model, {
      target: { value: 'haiku' },
    });

    await waitFor(() => {
      expect(model).toHaveValue('haiku');

      expect(
        screen.getByLabelText('Thinking effort'),
      ).toHaveValue('');
    });

    expect(fetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          model: 'haiku',
          effort: null,
        }),
      }),
    );
  });

  it('keeps the previous settings when saving fails', async () => {
    const fetch = vi.fn(
      async (_url: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          return Response.json(
            {
              error: {
                code: 'unavailable',
                message: 'Service unavailable.',
                nextStep: 'try_later',
              },
            },
            { status: 503 },
          );
        }

        return Response.json({
          settings: {
            model: 'sonnet',
            effort: 'medium',
          },
          models,
        });
      },
    );

    vi.stubGlobal('fetch', fetch);

    renderPanel();

    const model = await screen.findByLabelText('AI model');

    fireEvent.change(model, {
      target: { value: 'opus' },
    });

    expect(await screen.findByRole('alert')).toBeVisible();

    expect(model).toHaveValue('sonnet');

    expect(
      screen.getByLabelText('Thinking effort'),
    ).toHaveValue('medium');
  });

  it('shows the current model when no models are available', async () => {
    mockSettings(
      {
        model: 'sonnet',
        effort: null,
      },
      [],
    );

    renderPanel();

    const model = await screen.findByLabelText('AI model');

    expect(model).toHaveValue('sonnet');
    expect(model).toBeDisabled();

    expect(
      screen.getByText(
        'Unable to load the available models. Your current model is shown.',
      ),
    ).toBeVisible();
  });

  it('closes the panel when Close is selected', async () => {
    mockSettings();

    const onClose = renderPanel();

    await screen.findByLabelText('AI model');

    fireEvent.click(
      screen.getByRole('button', { name: 'Close' }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});