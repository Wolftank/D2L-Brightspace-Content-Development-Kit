import type { TurnsRepo } from '../db/turns.js';
import { ProjectChanging, TurnActive } from '../errors.js';

export interface ProjectChangesDeps {
  turns: Pick<TurnsRepo, 'findActive'>;
}

/** Lets one change at a time replace a project's output, between its turns: a format change or a restore. */
export interface ProjectChanges {
  /**
   * Runs `work` as the project's change and returns its result. Throws
   * `TurnActive` while the project has a `queued` or `running` turn, and
   * `ProjectChanging` while an earlier change is still at work.
   */
  run<T>(projectId: string, work: () => Promise<T>): Promise<T>;

  /** Whether a change to the project is at work. No turn may start until it ends. */
  changing(projectId: string): boolean;
}

export function createProjectChanges(deps: ProjectChangesDeps): ProjectChanges {
  const changing = new Set<string>();

  return {
    async run(projectId, work) {
      const active = deps.turns.findActive(projectId);
      if (active) throw new TurnActive(active.id);
      if (changing.has(projectId)) throw new ProjectChanging();
      // Claimed in the same step as the checks, so a message arriving while `work` waits on the disk is refused.
      changing.add(projectId);
      try {
        return await work();
      } finally {
        changing.delete(projectId);
      }
    },

    changing: (projectId) => changing.has(projectId),
  };
}
