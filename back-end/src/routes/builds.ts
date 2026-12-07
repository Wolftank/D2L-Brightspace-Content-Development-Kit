import { finished } from 'node:stream';
import { Router } from 'express';
import type { BuildResponse, RestoreBuildResponse } from '@cdk/contract';
import type { Deps } from '../deps.js';
import { log } from '../log.js';

export function buildsRouter(deps: Deps): Router {
  const router = Router();

  router.get('/builds/:buildId', (req, res) => {
    res.status(200).json({ build: deps.builds.get(req.user.id, req.params.buildId), deployments: [] } satisfies BuildResponse);
  });

  router.get('/builds/:buildId/download', async (req, res) => {
    const { filename, stream, cancel } = await deps.builds.download(req.user.id, req.params.buildId);
    res.attachment(filename);
    stream.on('error', (err) => {
      log.error({ buildId: req.params.buildId, err }, 'Failed to stream the build zip');
      res.destroy(err);
    });
    stream.pipe(res);
    // Registered after pipe, whose own close handler pauses the stream that cancel resumes.
    finished(res, (err) => {
      if (err) cancel();
    });
  });

  router.post('/builds/:buildId/restore', async (req, res) => {
    const build = await deps.restores.restore(req.user.id, req.params.buildId);
    res.status(200).json({ build } satisfies RestoreBuildResponse);
  });

  return router;
}
