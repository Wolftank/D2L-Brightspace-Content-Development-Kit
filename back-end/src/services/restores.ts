import type { Build as ApiBuild } from '@cdk/contract';
import type { ProjectsRepo } from '../db/projects.js';
import { NotFound } from '../errors.js';
import { log } from '../log.js';
import type { EventService } from '../pipeline/events.js';
import type { BuildService } from './builds.js';
import type { ProjectChanges } from './changes.js';
import { toApi } from './projects.js';
import type { WorkspaceService } from './workspaces.js';

export interface RestoreServiceDeps {
  builds: Pick<BuildService, 'getReady' | 'latest' | 'create'>;
  projects: Pick<ProjectsRepo, 'getById' | 'setAvenue'>;
  workspaces: Pick<WorkspaceService, 'hashOutput' | 'restoreOutput'>;
  changes: Pick<ProjectChanges, 'run'>;
  events: Pick<EventService, 'append'>;
}

/** Restores an earlier build version as its project's output. */
export interface RestoreService {
  /**
   * Replaces the project's output with the files of `ownerId`'s `ready` build
   * and builds them as a new version, which names the restored version in
   * `restoredFromVersion` and keeps its suggestions. A project in another
   * avenue takes the build's, with `project.updated`. When the output and the
   * latest build already hold the build's files, returns the latest build
   * instead. Throws `BuildNotFound`, `BuildNotReady`, or `BuildFailed` as a
   * download does, `TurnActive` while the project has a `queued` or `running`
   * turn, and `ProjectChanging` while an earlier change to the project is
   * still at work.
   */
  restore(ownerId: string, buildId: string): Promise<ApiBuild>;
}

export function createRestoreService(deps: RestoreServiceDeps): RestoreService {
  return {
    async restore(ownerId, buildId) {
      const restored = deps.builds.getReady(ownerId, buildId);
      const { projectId } = restored;

      return deps.changes.run(projectId, async () => {
        const latest = deps.builds.latest(projectId);
        if (latest?.outputHash === restored.outputHash && (await deps.workspaces.hashOutput(projectId)) === restored.outputHash) {
          return latest;
        }

        await deps.workspaces.restoreOutput(projectId, String(restored.version));
        if (deps.projects.getById(projectId)?.avenue !== restored.avenue) {
          const project = deps.projects.setAvenue(projectId, restored.avenue);
          if (!project) throw new NotFound();
          deps.events.append({ projectId, kind: 'project.updated', payload: { project: toApi(project) } });
        }
        log.info({ projectId, restoredFromVersion: restored.version, avenue: restored.avenue }, 'Build version restored');
        return deps.builds.create(projectId, { restoredFromVersion: restored.version, suggestions: restored.suggestions });
      });
    },
  };
}
