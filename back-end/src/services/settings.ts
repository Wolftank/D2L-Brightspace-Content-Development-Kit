import type { AgentSettings, Effort, ModelOption, SettingsResponse } from '@cdk/contract';
import type { AgentDriver } from '../agent/AgentDriver.js';
import type { SettingsRepo } from '../db/settings.js';
import { InvalidSetting, type SettingName } from '../errors.js';

export interface SettingsServiceDeps {
  settings: SettingsRepo;
  driver: Pick<AgentDriver, 'defaultModel' | 'models'>;
}

/** The instructor's model and effort, which every request they start runs on. */
export interface SettingsService {
  /** The instructor's settings, with the agent's default model until they choose one. */
  get(userId: string): AgentSettings;
  /** The instructor's settings and the models their agent account can use. */
  withModels(userId: string): Promise<SettingsResponse>;
  /**
   * Applies `change` to the instructor's settings, stores them, and returns them.
   * An omitted field keeps its value.
   *
   * @throws InvalidSetting when the resulting model or effort is one `invalidSetting` names.
   */
  update(userId: string, change: SettingsChange): Promise<AgentSettings>;
}

/** A requested change to the settings, before it is checked against the models. */
export interface SettingsChange {
  model?: string;
  effort?: string | null;
}

/** The model in `models` that `model` names, by its id or by the full model id it resolves to. */
export function findModel(models: ModelOption[], model: string): ModelOption | undefined {
  return models.find((option) => option.id === model || option.resolvesTo === model);
}

/**
 * The setting in `candidate` that `models` does not allow, or undefined when
 * both are allowed. A model must be in `models`, except `defaultModel`, which
 * is always allowed. An effort must be null or one the model supports, so
 * `defaultModel` with no listed model runs only the default effort.
 */
export function invalidSetting(candidate: { model: string; effort: string | null }, models: ModelOption[], defaultModel: string): SettingName | undefined {
  const option = findModel(models, candidate.model);
  if (!option && candidate.model !== defaultModel) return 'model';
  if (candidate.effort !== null && !option?.efforts.includes(candidate.effort as Effort)) return 'effort';
  return undefined;
}

export function createSettingsService(deps: SettingsServiceDeps): SettingsService {
  function get(userId: string): AgentSettings {
    const stored = deps.settings.get(userId);
    return { model: stored?.model ?? deps.driver.defaultModel, effort: stored?.effort ?? null };
  }

  return {
    get,

    async withModels(userId) {
      return { settings: get(userId), models: await deps.driver.models() };
    },

    async update(userId, change) {
      const stored = deps.settings.get(userId);
      const current = get(userId);
      const next = { model: change.model ?? current.model, effort: change.effort === undefined ? current.effort : change.effort };
      const invalid = invalidSetting(next, await deps.driver.models(), deps.driver.defaultModel);
      if (invalid) throw new InvalidSetting(invalid);
      const effort = next.effort as Effort | null;
      deps.settings.set({ userId, model: change.model ?? stored?.model ?? null, effort });
      return { model: next.model, effort };
    },
  };
}
