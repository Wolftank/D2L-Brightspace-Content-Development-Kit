import { FileUploading, NotFound, ProjectChanging } from '../errors.js';

/** Work on a project that waits on the disk, so other work on the project must not start while it runs. */
export type ProjectWork = 'creating' | 'uploading' | 'changing_avenue' | 'restoring' | 'deleting';

/** Work that can run alongside work of the same kind. Every other kind holds the project alone. */
const SHARED_WORK: ReadonlySet<ProjectWork> = new Set(['uploading']);

/**
 * Which work holds each project, in memory. Work claims a project in the same
 * synchronous step as its checks, so work arriving while it waits on the disk
 * is refused rather than running on a project that is changing under it.
 */
export interface ProjectClaims {
  /**
   * Claims the project for `work` and returns the function that releases the
   * claim. Throws the refusal of the work holding the project when the two
   * conflict: `NotFound` while it is being created or deleted,
   * `ProjectChanging` while its avenue is changing or a build is being
   * restored, and `FileUploading` while a file is being uploaded to it.
   */
  claim(projectId: string, work: ProjectWork): () => void;

  /**
   * Throws the refusal of work holding the project alone, as `claim` does. For
   * a change that waits on nothing and so holds no claim, such as queueing a
   * turn.
   */
  refuseExclusive(projectId: string): void;

  /** Whether any work holds the project. */
  held(projectId: string): boolean;
}

export function createProjectClaims(): ProjectClaims {
  const holders = new Map<string, ProjectWork[]>();

  function exclusiveHolder(projectId: string): ProjectWork | undefined {
    return holders.get(projectId)?.find((work) => !SHARED_WORK.has(work));
  }

  return {
    claim(projectId, work) {
      const held = holders.get(projectId) ?? [];
      const conflict = SHARED_WORK.has(work) ? held.find((other) => other !== work) : held[0];
      if (conflict) throw refusal(conflict);
      holders.set(projectId, [...held, work]);

      let released = false;
      return () => {
        if (released) return;
        released = true;
        const remaining = [...(holders.get(projectId) ?? [])];
        remaining.splice(remaining.indexOf(work), 1);
        if (remaining.length === 0) holders.delete(projectId);
        else holders.set(projectId, remaining);
      };
    },

    refuseExclusive(projectId) {
      const holder = exclusiveHolder(projectId);
      if (holder) throw refusal(holder);
    },

    held: (projectId) => holders.has(projectId),
  };
}

function refusal(work: ProjectWork): Error {
  switch (work) {
    case 'creating':
    case 'deleting':
      return new NotFound();
    case 'changing_avenue':
    case 'restoring':
      return new ProjectChanging();
    case 'uploading':
      return new FileUploading();
  }
}
