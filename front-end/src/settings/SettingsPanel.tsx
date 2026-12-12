import { useEffect, useId, useRef, useState } from 'react';
import type {
  AgentSettings,
  Effort,
  ModelOption,
  UpdateSettingsRequest,
} from '@cdk/contract';
import { ApiError, getSettings, updateSettings } from '../api/client';
import './settings.css';

const EFFORT_LABELS: Record<Effort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Maximum',
};

interface SettingsPanelProps {
  onClose: () => void;
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const headingId = useId();
  const modelId = useId();
  const modelDescriptionId = useId();
  const effortId = useId();
  const effortDescriptionId = useId();

  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;

    if (dialog && !dialog.open) {
      dialog.showModal();
    }

    closeButtonRef.current?.focus();

    let cancelled = false;

    void getSettings()
      .then(result => {
        if (!cancelled) {
          setSettings(result.settings);
          setModels(result.models);
        }
      })
      .catch(caught => {
        if (!cancelled) {
          setError(
            caught instanceof ApiError
              ? caught.message
              : 'Unable to load settings.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      dialog?.close();
    };
  }, []);

  const selectedModel = models.find(
    model =>
      model.id === settings?.model ||
      model.resolvesTo === settings?.model,
  );

  async function saveSettings(change: UpdateSettingsRequest) {
    if (saving || !settings) return;

    setSaving(true);
    setSaved(false);
    setError('');

    try {
      const result = await updateSettings(change);
      setSettings(result.settings);
      setSaved(true);
    } catch (caught) {
      setError(
        caught instanceof ApiError
          ? caught.message
          : 'Unable to save settings.',
      );
    } finally {
      setSaving(false);
    }
  }

  function changeModel(modelId: string) {
    const model = models.find(option => option.id === modelId);

    if (!model || !settings) return;

    const effort = settings.effort;

    void saveSettings({
      model: model.id,
      effort:
        effort && model.efforts.includes(effort)
          ? effort
          : null,
    });
  }

  function changeEffort(value: string) {
    void saveSettings({
      effort: value === '' ? null : (value as Effort),
    });
  }

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      aria-labelledby={headingId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="settings-heading">
        <h2 id={headingId}>Settings</h2>

        <button
          ref={closeButtonRef}
          type="button"
          className="settings-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      <p className="settings-intro">
        Changes apply from your next request.
      </p>

      {loading && <p role="status">Loading settings…</p>}

      {settings && (
        <div className="settings-fields">
          <label htmlFor={modelId}>AI model</label>

          <select
            id={modelId}
            value={selectedModel?.id ?? settings.model}
            disabled={saving || models.length === 0}
            aria-describedby={modelDescriptionId}
            onChange={event => changeModel(event.target.value)}
          >
            {!selectedModel && (
              <option value={settings.model}>
                {settings.model}
              </option>
            )}

            {models.map(model => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
          </select>

          <p id={modelDescriptionId} className="hint">
            {models.length === 0
              ? 'Unable to load the available models. Your current model is shown.'
              : selectedModel?.description}
          </p>

          {models.length > 0 && (
            <ul className="settings-model-descriptions">
              {models.map(model => (
                <li key={model.id}>
                  <strong>{model.name}:</strong> {model.description}
                </li>
              ))}
            </ul>
          )}

          <label htmlFor={effortId}>Thinking effort</label>

          <select
            id={effortId}
            value={settings.effort ?? ''}
            disabled={saving || !selectedModel}
            aria-describedby={effortDescriptionId}
            onChange={event => changeEffort(event.target.value)}
          >
            <option value="">Default</option>

            {settings.effort &&
              !selectedModel?.efforts.includes(settings.effort) && (
                <option value={settings.effort} disabled>
                  {EFFORT_LABELS[settings.effort]}
                </option>
              )}

            {selectedModel?.efforts.map(effort => (
              <option key={effort} value={effort}>
                {EFFORT_LABELS[effort]}
              </option>
            ))}
          </select>

          <p id={effortDescriptionId} className="hint">
            More effort can give better results, but takes longer
            and uses more of your Claude plan.
          </p>
        </div>
      )}

      <div className="settings-feedback">
        <p role="status">
          {saving ? 'Saving…' : saved ? 'Saved' : ''}
        </p>

        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </dialog>
  );
}