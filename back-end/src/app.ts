import express, { type Express } from 'express';
import type { Deps } from './deps.js';
import { errorHandler, NotFound } from './errors.js';
import { identity } from './identity.js';
import { originGuard } from './origin-guard.js';
import { previewOrigin } from './preview/routes.js';
import { agentRouter } from './routes/agent.js';
import { buildsRouter } from './routes/builds.js';
import { eventsRouter } from './routes/events.js';
import { filesRouter } from './routes/files.js';
import { healthRouter } from './routes/health.js';
import { meRouter } from './routes/me.js';
import { messagesRouter } from './routes/messages.js';
import { projectsRouter } from './routes/projects.js';
import { settingsRouter } from './routes/settings.js';
import { turnsRouter } from './routes/turns.js';
import { requestLog } from './request-log.js';

/** Builds the app from `deps` without listening. Real deps come from
 *  `server.ts`; tests pass fakes. */
export function createApp(deps: Deps): Express {
  const app = express();

  app.use(requestLog());
  app.use(express.json());
  app.use(identity(deps));
  app.use(previewOrigin(deps));

  app.use('/api', originGuard({ appOrigin: deps.preview.appOrigin, launchToken: deps.launchToken }));
  app.use('/api', healthRouter());
  app.use('/api', meRouter(deps));
  app.use('/api', agentRouter(deps));
  app.use('/api', settingsRouter(deps));
  app.use('/api', projectsRouter(deps));
  app.use('/api', filesRouter(deps));
  app.use('/api', messagesRouter(deps));
  app.use('/api', turnsRouter(deps));
  app.use('/api', buildsRouter(deps));
  app.use('/api', eventsRouter(deps));
  app.use('/api', (_req, _res, next) => next(new NotFound('Not found')));
  if (deps.appDir) app.use(express.static(deps.appDir));

  app.use(errorHandler);

  return app;
}
