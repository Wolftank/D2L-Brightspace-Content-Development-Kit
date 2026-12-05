import type { AgentDriver } from './agent/AgentDriver.js';
import type { UsersRepo } from './db/users.js';
import type { EventService } from './pipeline/events.js';
import type { PreviewSettings } from './preview/routes.js';
import type { AvenueService } from './services/avenues.js';
import type { BuildService } from './services/builds.js';
import type { ProjectChanges } from './services/changes.js';
import type { FileService } from './services/files.js';
import type { MessageService } from './services/messages.js';
import type { ProjectService } from './services/projects.js';
import type { RestoreService } from './services/restores.js';
import type { SettingsService } from './services/settings.js';
import type { TurnService } from './services/turns.js';

/** Everything the app needs: one field per service, repository, and driver, plus the preview origin's settings and the built front end. */
export interface Deps {
  users: UsersRepo;
  projects: ProjectService;
  avenues: Pick<AvenueService, 'setForOwner'>;
  changes: Pick<ProjectChanges, 'changing'>;
  turns: TurnService;
  messages: MessageService;
  files: FileService;
  builds: Pick<BuildService, 'get' | 'download' | 'previewFile'>;
  restores: RestoreService;
  events: EventService;
  settings: Pick<SettingsService, 'withModels' | 'update'>;
  driver: Pick<AgentDriver, 'name' | 'probe' | 'signIn'>;
  preview: PreviewSettings;
  /** When set, the origin guard requires this token in the `cdk_launch` cookie on every API request. */
  launchToken?: string;
  /** The built front end to serve on the app origin, when the back end serves the app. */
  appDir?: string;
}
