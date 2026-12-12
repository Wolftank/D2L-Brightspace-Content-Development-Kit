import type { ModelOption } from '@cdk/contract';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentDriver } from '../agent/AgentDriver.js';
import { createScriptedAgentDriver, SCRIPTED_DEFAULT_MODEL, SCRIPTED_MODELS } from '../agent/scripted.js';
import { createApp } from '../app.js';
import type { Db } from '../db/index.js';
import { createSettingsRepo } from '../db/settings.js';
import { testDb } from '../db/test-db.js';
import { createUsersRepo } from '../db/users.js';
import { createSettingsService } from '../services/settings.js';
import { fakeDeps } from '../test/deps.js';

const TOKEN = 'test-launch-token';

describe('settings routes', () => {
  let db: Db;

  function app({ models, launchToken }: { models?: ModelOption[]; launchToken?: string } = {}) {
    const scripted = createScriptedAgentDriver();
    const driver: Pick<AgentDriver, 'defaultModel' | 'models'> = models ? { defaultModel: scripted.defaultModel, models: async () => models } : scripted;
    return createApp(
      fakeDeps({
        users: createUsersRepo(db),
        settings: createSettingsService({ settings: createSettingsRepo(db), driver }),
        launchToken,
      }),
    );
  }

  beforeEach(() => {
    db = testDb();
  });

  it("starts with the agent's default model and default effort, and lists the agent's models", async () => {
    const res = await request(app()).get('/api/settings');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ settings: { model: SCRIPTED_DEFAULT_MODEL, effort: null }, models: SCRIPTED_MODELS });
  });

  it('changes the model and effort, and reads them back', async () => {
    const changed = await request(app()).patch('/api/settings').send({ model: 'quick', effort: 'medium' });

    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ settings: { model: 'quick', effort: 'medium' } });
    expect((await request(app()).get('/api/settings')).body.settings).toEqual({ model: 'quick', effort: 'medium' });
  });

  it('keeps a field the change leaves out', async () => {
    await request(app()).patch('/api/settings').send({ model: 'quick', effort: 'low' });

    expect((await request(app()).patch('/api/settings').send({ effort: 'medium' })).body.settings).toEqual({ model: 'quick', effort: 'medium' });
    expect((await request(app()).patch('/api/settings').send({ model: 'standard' })).body.settings).toEqual({ model: 'standard', effort: 'medium' });
  });

  it('goes back to the default effort with a null effort', async () => {
    await request(app()).patch('/api/settings').send({ model: 'standard', effort: 'max' });

    expect((await request(app()).patch('/api/settings').send({ effort: null })).body.settings).toEqual({ model: 'standard', effort: null });
  });

  it('accepts the default model by the full model id an alias resolves to', async () => {
    const res = await request(app()).patch('/api/settings').send({ model: SCRIPTED_DEFAULT_MODEL, effort: 'xhigh' });

    expect(res.body.settings).toEqual({ model: SCRIPTED_DEFAULT_MODEL, effort: 'xhigh' });
  });

  it.each([
    ['an unknown model', { model: 'claude-unknown' }, 'model'],
    ['an effort the model does not support', { model: 'quick', effort: 'high' }, 'effort'],
    ['an effort on a model with only the default effort', { model: 'plain', effort: 'low' }, 'effort'],
    ['an effort that does not exist', { effort: 'huge' }, 'effort'],
  ])('refuses %s with 400 invalid_request and keeps the settings', async (_case, body, field) => {
    await request(app()).patch('/api/settings').send({ model: 'quick', effort: 'low' });

    const res = await request(app()).patch('/api/settings').send(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'invalid_request', nextStep: 'send_again', details: { field } });
    expect((await request(app()).get('/api/settings')).body.settings).toEqual({ model: 'quick', effort: 'low' });
  });

  it("refuses a model change that keeps an effort the new model doesn't support", async () => {
    await request(app()).patch('/api/settings').send({ model: 'standard', effort: 'max' });

    const res = await request(app()).patch('/api/settings').send({ model: 'plain' });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual({ field: 'effort' });
  });

  it.each([
    ['a blank model', { model: '  ' }],
    ['a model that is not text', { model: 5 }],
  ])('refuses %s with 400 invalid_request', async (_case, body) => {
    const res = await request(app()).patch('/api/settings').send(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });

  describe('when the agent cannot list its models', () => {
    it('still loads the settings, with no models', async () => {
      await request(app()).patch('/api/settings').send({ model: 'quick', effort: 'low' });

      const res = await request(app({ models: [] })).get('/api/settings');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ settings: { model: 'quick', effort: 'low' }, models: [] });
    });

    it('allows only the default model with the default effort', async () => {
      await request(app()).patch('/api/settings').send({ model: 'quick', effort: 'low' });
      const noModels = app({ models: [] });

      expect((await request(noModels).patch('/api/settings').send({ model: 'standard' })).body.error.details).toEqual({ field: 'model' });
      expect((await request(noModels).patch('/api/settings').send({ model: SCRIPTED_DEFAULT_MODEL })).body.error.details).toEqual({ field: 'effort' });
      const reset = await request(noModels).patch('/api/settings').send({ model: SCRIPTED_DEFAULT_MODEL, effort: null });
      expect(reset.status).toBe(200);
      expect(reset.body.settings).toEqual({ model: SCRIPTED_DEFAULT_MODEL, effort: null });
    });
  });

  it('answers only the app: another origin, or no launch token when one is set, gets 403', async () => {
    const guarded = app({ launchToken: TOKEN });

    expect((await request(app()).get('/api/settings').set('Origin', 'https://evil.example.com')).status).toBe(403);
    expect((await request(app()).patch('/api/settings').set('Origin', 'https://evil.example.com').send({ effort: null })).status).toBe(403);
    expect((await request(guarded).get('/api/settings')).status).toBe(403);
    expect((await request(guarded).patch('/api/settings').send({ effort: null })).status).toBe(403);
    expect((await request(guarded).get('/api/settings').set('Cookie', `cdk_launch=${TOKEN}`)).status).toBe(200);
  });
});
