import type { ModelOption } from '@cdk/contract';
import { describe, expect, it } from 'vitest';
import { findModel, invalidSetting } from './settings.js';

const DEFAULT_MODEL = 'claude-sonnet-5-5';

const MODELS: ModelOption[] = [
  { id: 'sonnet', resolvesTo: DEFAULT_MODEL, name: 'Sonnet', description: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'plain', name: 'Plain', description: 'Default effort only', efforts: [] },
];

describe('findModel', () => {
  it('finds a model by its id or by the full model id it resolves to', () => {
    expect(findModel(MODELS, 'sonnet')?.id).toBe('sonnet');
    expect(findModel(MODELS, DEFAULT_MODEL)?.id).toBe('sonnet');
    expect(findModel(MODELS, 'missing')).toBeUndefined();
  });
});

describe('invalidSetting', () => {
  it.each([
    ['a listed model with the default effort', { model: 'sonnet', effort: null }],
    ['a listed model with an effort it supports', { model: 'sonnet', effort: 'high' }],
    ['the default model by the id it resolves from', { model: DEFAULT_MODEL, effort: 'low' }],
    ['a model with only the default effort', { model: 'plain', effort: null }],
  ])('allows %s', (_case, candidate) => {
    expect(invalidSetting(candidate, MODELS, DEFAULT_MODEL)).toBeUndefined();
  });

  it.each([
    ['an unknown model', { model: 'claude-unknown', effort: null }, 'model'],
    ['an effort the model does not support', { model: 'sonnet', effort: 'max' }, 'effort'],
    ['any effort on a model with only the default effort', { model: 'plain', effort: 'low' }, 'effort'],
    ['an effort that does not exist', { model: 'sonnet', effort: 'huge' }, 'effort'],
  ])('refuses %s', (_case, candidate, field) => {
    expect(invalidSetting(candidate, MODELS, DEFAULT_MODEL)).toBe(field);
  });

  it('always allows the default model, even when it is not in the list', () => {
    const withoutDefault = MODELS.filter((option) => option.id !== 'sonnet');

    expect(invalidSetting({ model: DEFAULT_MODEL, effort: null }, withoutDefault, DEFAULT_MODEL)).toBeUndefined();
  });

  it('allows only the default model with the default effort when the list is empty', () => {
    expect(invalidSetting({ model: DEFAULT_MODEL, effort: null }, [], DEFAULT_MODEL)).toBeUndefined();
    expect(invalidSetting({ model: DEFAULT_MODEL, effort: 'low' }, [], DEFAULT_MODEL)).toBe('effort');
    expect(invalidSetting({ model: 'sonnet', effort: null }, [], DEFAULT_MODEL)).toBe('model');
  });
});
