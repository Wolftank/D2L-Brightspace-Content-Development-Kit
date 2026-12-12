import { Router } from 'express';
import { z } from 'zod';
import type { SettingsResponse, UpdateSettingsResponse } from '@cdk/contract';
import type { Deps } from '../deps.js';

const updateSettingsBody = z.object({
  model: z.string().trim().min(1, 'must not be blank').optional(),
  effort: z.string().nullable().optional(),
});

export function settingsRouter(deps: Deps): Router {
  const router = Router();

  router.get('/settings', async (req, res) => {
    res.status(200).json((await deps.settings.withModels(req.user.id)) satisfies SettingsResponse);
  });

  router.patch('/settings', async (req, res) => {
    const change = updateSettingsBody.parse(req.body);
    const settings = await deps.settings.update(req.user.id, change);
    req.log.info({ settings }, 'Settings changed');
    res.status(200).json({ settings } satisfies UpdateSettingsResponse);
  });

  return router;
}
