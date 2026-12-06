import { randomUUID } from 'node:crypto';
import type { Project as ApiProject, BuildableAvenue, BuildSummary, ProjectListResponse, ProjectResponse } from '@cdk/contract';
import type { BuildsRepo } from '../db/builds.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { Build, Project } from '../db/schema.js';
import type { TurnsRepo } from '../db/turns.js';
import type { Logger } from 'pino';
import { NotFound, TurnActive } from '../errors.js';
import { log } from '../log.js';
import type { EventService } from '../pipeline/events.js';
import type { SessionService } from '../pipeline/sessions.js';
import type { ProjectClaims } from './claims.js';
import type { WorkspaceService } from './workspaces.js';

export interface CreateProjectInput {
  title: string;
  /** Omitted for a project whose avenue the agent picks. */
  avenue?: BuildableAvenue;
}

export interface ProjectServiceDeps {
  projects: Pick<ProjectsRepo, 'create' | 'get' | 'getById' | 'listByOwner' | 'setTitle' | 'delete'>;
  workspaces: Pick<WorkspaceService, 'create' | 'remove' | 'projectIds'>;
  builds: Pick<BuildsRepo, 'listByProject' | 'latest'>;
  turns: Pick<TurnsRepo, 'findActive'>;
  events: Pick<EventService, 'append' | 'end'>;
  sessions: Pick<SessionService, 'close'>;
  claims: Pick<ProjectClaims, 'claim' | 'held'>;
}

export interface ProjectService {
  /**
   * Provisions the project's workspace, then stores the project, so a stored
   * project always has a complete workspace. Holds the new project's
   * `creating` claim throughout. On failure the workspace is removed and the
   * error rethrown.
   */
  create(ownerId: string, input: CreateProjectInput): Promise<ApiProject>;
  /** The project with its build summaries (oldest first) and active turn, if it is `ownerId`'s; otherwise throws `NotFound`. */
  get(ownerId: string, id: string): ProjectResponse;
  /** `ownerId`'s projects, most recently used first, each with its latest build. */
  list(ownerId: string): ProjectListResponse;
  /**
   * Stores a new title for `ownerId`'s project and emits `project.updated`.
   * The title must already be trimmed and not blank. Allowed during a turn,
   * since a turn reads the title when it starts. Throws `NotFound` for an
   * unknown or another owner's project.
   */
  rename(ownerId: string, id: string, title: string): ApiProject;
  /**
   * Deletes `ownerId`'s project, holding its `deleting` claim throughout:
   * closes its open session, deletes its rows, ends its event stream, and
   * removes its folder. A session that fails to close and a folder that fails
   * to be removed are logged and leave the delete complete; the folder is
   * removed by `removeLeftovers` at the next start. Throws `NotFound`
   * for an unknown or another owner's project, `TurnActive` while the project
   * has a `queued` or `running` turn, and the refusal of other work holding
   * the project. `logger` records the deletion with the request's ID.
   */
  delete(ownerId: string, id: string, logger: Logger): Promise<void>;
  /**
   * Removes every project folder that has no project and no claim: what a
   * delete could not remove. Logs each folder removed and each that fails.
   */
  removeLeftovers(): Promise<void>;
}

export function createProjectService(deps: ProjectServiceDeps): ProjectService {
  return {
    async create(ownerId, { title, avenue }) {
      const id = randomUUID();
      const release = deps.claims.claim(id, 'creating');
      try {
        await deps.workspaces.create(id, avenue ?? null);
        return toApi(deps.projects.create({ id, ownerId, title, avenue }));
      } catch (err) {
        await deps.workspaces.remove(id).catch((removeErr: unknown) => {
          log.error({ projectId: id, err: removeErr }, 'Failed to remove the workspace after project setup failed');
        });
        throw err;
      } finally {
        release();
      }
    },

    get(ownerId, id) {
      const project = deps.projects.get(ownerId, id);
      if (!project) throw new NotFound();
      return {
        project: toApi(project),
        builds: deps.builds.listByProject(id).map(toSummary),
        activeTurn: deps.turns.findActive(id),
      } satisfies ProjectResponse;
    },

    list(ownerId) {
      return {
        items: deps.projects.listByOwner(ownerId).map((project) => {
          const latest = deps.builds.latest(project.id);
          return { project: toApi(project), latestBuild: latest ? toSummary(latest) : null };
        }),
      };
    },

    rename(ownerId, id, title) {
      const project = deps.projects.get(ownerId, id);
      if (!project) throw new NotFound();
      const updated = deps.projects.setTitle(id, title);
      if (!updated) throw new NotFound();
      log.info({ projectId: id }, 'Project renamed');
      deps.events.append({ projectId: id, kind: 'project.updated', payload: { project: toApi(updated) } });
      return toApi(updated);
    },

    async delete(ownerId, id, logger) {
      if (!deps.projects.get(ownerId, id)) throw new NotFound();
      const active = deps.turns.findActive(id);
      if (active) throw new TurnActive(active.id);
      const release = deps.claims.claim(id, 'deleting');
      try {
        await deps.sessions.close(id).catch((err: unknown) => {
          logger.warn({ projectId: id, err }, "The deleted project's session could not be closed");
        });
        deps.projects.delete(id);
        deps.events.end(id);
        logger.info({ projectId: id }, 'Project deleted');
        await deps.workspaces.remove(id).catch((err: unknown) => {
          logger.warn({ projectId: id, err }, "The deleted project's folder could not be removed; it is removed at the next start");
        });
      } finally {
        release();
      }
    },

    async removeLeftovers() {
      for (const id of await deps.workspaces.projectIds()) {
        if (deps.projects.getById(id) || deps.claims.held(id)) continue;
        try {
          await deps.workspaces.remove(id);
          log.info({ projectId: id }, 'Leftover project folder removed');
        } catch (err) {
          log.warn({ projectId: id, err }, 'Leftover project folder could not be removed');
        }
      }
    },
  };
}

function toSummary({ id, version, status, createdAt }: Build): BuildSummary {
  return { id, version, status, createdAt };
}

export function toApi(project: Project): ApiProject {
  return { ...project, targetCourse: null };
}
