import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateProjectInput as CreateProjectRow } from '../db/projects.js';
import type { Build, Project, Turn } from '../db/schema.js';
import { NotFound, ProjectChanging, TurnActive } from '../errors.js';
import { log } from '../log.js';
import { createProjectClaims } from './claims.js';
import { createProjectService, type ProjectServiceDeps } from './projects.js';
import { captureLog } from '../test/log.js';

function setup() {
  const rows = new Map<string, Project>();
  const steps: string[] = [];
  const deps = {
    projects: {
      create: vi.fn((input: CreateProjectRow): Project => {
        steps.push('row');
        const project = { ...input, avenue: input.avenue ?? null, sessionId: null, createdAt: 1, updatedAt: 1 };
        rows.set(project.id, project);
        return project;
      }),
      get: vi.fn((ownerId: string, id: string) => {
        const project = rows.get(id);
        return project?.ownerId === ownerId ? project : undefined;
      }),
      getById: vi.fn((id: string) => rows.get(id)),
      listByOwner: vi.fn((ownerId: string) => [...rows.values()].filter((project) => project.ownerId === ownerId).reverse()),
      setTitle: vi.fn((id: string, title: string) => {
        const project = rows.get(id);
        if (!project) return undefined;
        const renamed = { ...project, title, updatedAt: project.updatedAt + 1 };
        rows.set(id, renamed);
        return renamed;
      }),
      delete: vi.fn((id: string) => {
        steps.push('rows deleted');
        rows.delete(id);
      }),
    },
    workspaces: {
      create: vi.fn(async (projectId: string) => {
        steps.push(`workspace ${projectId}`);
      }),
      remove: vi.fn(async (projectId: string) => {
        steps.push(`folder removed ${projectId}`);
      }),
      projectIds: vi.fn(async (): Promise<string[]> => []),
      pathFor: (projectId: string) => `/data/projects/${projectId}/workspace`,
    },
    builds: { listByProject: vi.fn((): Build[] => []), latest: vi.fn((_projectId: string): Build | undefined => undefined) },
    turns: { findActive: vi.fn((): Turn | undefined => undefined) },
    events: {
      append: vi.fn(),
      end: vi.fn((projectId: string) => {
        steps.push(`events ended ${projectId}`);
      }),
    },
    sessions: {
      close: vi.fn(async (projectId: string) => {
        steps.push(`session closed ${projectId}`);
      }),
    },
    driver: {
      deleteSessions: vi.fn(async (workspaceDir: string) => {
        steps.push(`agent sessions deleted ${workspaceDir}`);
        return 2;
      }),
    },
    claims: createProjectClaims(),
  } satisfies ProjectServiceDeps;
  return { deps, service: createProjectService(deps), steps };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('project service', () => {
  describe('create', () => {
    it('provisions the workspace before storing the project, under the same id', async () => {
      const { service, steps } = setup();

      const project = await service.create('owner-1', { title: 'Cell division practice', avenue: 'scorm' });

      expect(steps).toEqual([`workspace ${project.id}`, 'row']);
      expect(project).toMatchObject({ ownerId: 'owner-1', title: 'Cell division practice', avenue: 'scorm', targetCourse: null });
    });

    it('stores nothing and removes the workspace when provisioning fails', async () => {
      const { deps, service } = setup();
      deps.workspaces.create.mockRejectedValue(new Error('ENOSPC'));

      await expect(service.create('owner-1', { title: 'T', avenue: 'scorm' })).rejects.toThrow('ENOSPC');

      expect(deps.projects.create).not.toHaveBeenCalled();
      expect(deps.workspaces.remove).toHaveBeenCalledWith(deps.workspaces.create.mock.calls[0]![0]);
    });

    it('removes the workspace when storing the project fails', async () => {
      const { deps, service } = setup();
      deps.projects.create.mockImplementation(() => {
        throw new Error('database is locked');
      });

      await expect(service.create('owner-1', { title: 'T', avenue: 'scorm' })).rejects.toThrow('database is locked');

      expect(deps.workspaces.remove).toHaveBeenCalledOnce();
    });

    it('rethrows the setup error when removing the workspace also fails', async () => {
      const { deps, service } = setup();
      const logRecords = captureLog();
      deps.workspaces.create.mockRejectedValue(new Error('ENOSPC'));
      deps.workspaces.remove.mockRejectedValue(new Error('EBUSY'));

      await expect(service.create('owner-1', { title: 'T', avenue: 'scorm' })).rejects.toThrow('ENOSPC');
      expect(logRecords).toContainEqual(expect.objectContaining({ level: 50, err: expect.objectContaining({ message: 'EBUSY' }) }));
    });

    it('holds the new project until it is stored, so nothing else claims it meanwhile', async () => {
      const { deps, service } = setup();
      let claimedDuringCreate = false;
      deps.workspaces.create.mockImplementation(async (projectId: string) => {
        claimedDuringCreate = deps.claims.held(projectId);
      });

      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });

      expect(claimedDuringCreate).toBe(true);
      expect(deps.claims.held(project.id)).toBe(false);
    });
  });

  describe('get', () => {
    it('returns the project with build summaries, and no active turn when there is none', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.builds.listByProject.mockReturnValue([
        { id: 'build-1', version: 1, status: 'failed', createdAt: 5, qa: null, error: null } as Build,
        { id: 'build-2', version: 2, status: 'ready', createdAt: 6, qa: null, error: null } as Build,
      ]);

      const details = service.get('owner-1', project.id);

      expect(details).toEqual({
        project,
        builds: [
          { id: 'build-1', version: 1, status: 'failed', createdAt: 5 },
          { id: 'build-2', version: 2, status: 'ready', createdAt: 6 },
        ],
      });
      expect(details.activeTurn).toBeUndefined();
    });

    it('includes the active turn when the project has one', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      const turn = { id: 'turn-1', status: 'running' } as Turn;
      deps.turns.findActive.mockReturnValue(turn);

      expect(service.get('owner-1', project.id).activeTurn).toBe(turn);
    });

    it("throws NotFound for another owner's project and for an unknown id", async () => {
      const { service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });

      expect(() => service.get('owner-2', project.id)).toThrow(NotFound);
      expect(() => service.get('owner-1', 'missing')).toThrow(NotFound);
    });
  });

  describe('list', () => {
    it("lists the owner's projects in the repo's order, each with its latest build summary or null", async () => {
      const { deps, service } = setup();
      const older = await service.create('owner-1', { title: 'Older', avenue: 'scorm' });
      const newer = await service.create('owner-1', { title: 'Newer', avenue: 'scorm' });
      await service.create('owner-2', { title: 'Not theirs', avenue: 'scorm' });
      deps.builds.latest.mockImplementation((projectId) =>
        projectId === older.id ? ({ id: 'build-3', version: 3, status: 'ready', createdAt: 7, qa: null, error: null } as Build) : undefined,
      );

      expect(service.list('owner-1')).toEqual({
        items: [
          { project: newer, latestBuild: null },
          { project: older, latestBuild: { id: 'build-3', version: 3, status: 'ready', createdAt: 7 } },
        ],
      });
    });

    it('is empty for an owner with no projects', () => {
      expect(setup().service.list('owner-1')).toEqual({ items: [] });
    });
  });

  describe('rename', () => {
    it('stores the title and sends project.updated with the renamed project', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'Cell divison', avenue: 'scorm' });

      const renamed = service.rename('owner-1', project.id, 'Cell division');

      expect(renamed).toMatchObject({ id: project.id, title: 'Cell division', avenue: 'scorm', targetCourse: null });
      expect(deps.projects.setTitle).toHaveBeenCalledWith(project.id, 'Cell division');
      expect(deps.events.append).toHaveBeenCalledWith({ projectId: project.id, kind: 'project.updated', payload: { project: renamed } });
    });

    it('renames while a turn is active, since a turn reads the title when it starts', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.turns.findActive.mockReturnValue({ id: 'turn-1', status: 'running' } as Turn);

      expect(service.rename('owner-1', project.id, 'New title').title).toBe('New title');
    });

    it("throws NotFound for another owner's project and for an unknown id, and stores nothing", async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });

      expect(() => service.rename('owner-2', project.id, 'Taken over')).toThrow(NotFound);
      expect(() => service.rename('owner-1', 'missing', 'New title')).toThrow(NotFound);
      expect(deps.projects.setTitle).not.toHaveBeenCalled();
      expect(deps.events.append).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it("closes the session, deletes the agent's sessions, deletes the rows, ends the event stream, then removes the folder", async () => {
      const { service, steps } = setup();
      const project = await service.create('owner-1', { title: 'Week 3 quiz', avenue: 'scorm' });
      steps.length = 0;

      await service.delete('owner-1', project.id, log);

      expect(steps).toEqual([
        `session closed ${project.id}`,
        `agent sessions deleted /data/projects/${project.id}/workspace`,
        'rows deleted',
        `events ended ${project.id}`,
        `folder removed ${project.id}`,
      ]);
      expect(service.list('owner-1').items).toEqual([]);
    });

    it('logs the deletion with the project id and never the title', async () => {
      const { service } = setup();
      const project = await service.create('owner-1', { title: 'Week 3 quiz', avenue: 'scorm' });
      const logRecords = captureLog();

      await service.delete('owner-1', project.id, log);

      expect(logRecords).toContainEqual(expect.objectContaining({ level: 30, msg: 'Project deleted', projectId: project.id, agentSessions: 2 }));
      expect(JSON.stringify(logRecords)).not.toContain('Week 3 quiz');
    });

    it("throws NotFound for another owner's project and for an unknown id, and deletes nothing", async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });

      await expect(service.delete('owner-2', project.id, log)).rejects.toThrow(NotFound);
      await expect(service.delete('owner-1', 'missing', log)).rejects.toThrow(NotFound);
      expect(deps.projects.delete).not.toHaveBeenCalled();
    });

    it('throws TurnActive while the project has a queued or running turn, and deletes nothing', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.turns.findActive.mockReturnValue({ id: 'turn-1', status: 'running' } as Turn);

      await expect(service.delete('owner-1', project.id, log)).rejects.toThrow(TurnActive);
      expect(deps.sessions.close).not.toHaveBeenCalled();
      expect(deps.projects.delete).not.toHaveBeenCalled();
    });

    it('is refused with the refusal of other work holding the project', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      const release = deps.claims.claim(project.id, 'changing_avenue');

      await expect(service.delete('owner-1', project.id, log)).rejects.toThrow(ProjectChanging);
      expect(deps.projects.delete).not.toHaveBeenCalled();
      release();
      await service.delete('owner-1', project.id, log);
      expect(deps.projects.delete).toHaveBeenCalledOnce();
    });

    it('holds the project until the folder is removed, so work arriving meanwhile is refused', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      let finishClose!: () => void;
      deps.sessions.close.mockReturnValue(new Promise<void>((resolve) => (finishClose = resolve)));

      const deleting = service.delete('owner-1', project.id, log);

      expect(() => deps.claims.refuseExclusive(project.id)).toThrow(NotFound);
      expect(() => deps.claims.claim(project.id, 'uploading')).toThrow(NotFound);
      await expect(service.delete('owner-1', project.id, log)).rejects.toThrow(NotFound);
      finishClose();
      await deleting;
      expect(deps.claims.held(project.id)).toBe(false);
    });

    it('logs a session that fails to close and still deletes the project', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.sessions.close.mockRejectedValue(new Error('process did not exit'));
      const logRecords = captureLog();

      await service.delete('owner-1', project.id, log);

      expect(deps.projects.delete).toHaveBeenCalledWith(project.id);
      expect(deps.workspaces.remove).toHaveBeenCalledWith(project.id);
      expect(logRecords).toContainEqual(
        expect.objectContaining({ level: 40, projectId: project.id, err: expect.objectContaining({ message: 'process did not exit' }) }),
      );
    });

    it("logs the agent's sessions failing to be deleted, deletes the rows, and keeps the folder for the next start", async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.driver.deleteSessions.mockRejectedValue(new Error('EPERM'));
      const logRecords = captureLog();

      await service.delete('owner-1', project.id, log);

      expect(deps.projects.delete).toHaveBeenCalledWith(project.id);
      expect(deps.workspaces.remove).not.toHaveBeenCalled();
      expect(logRecords).toContainEqual(
        expect.objectContaining({ level: 40, projectId: project.id, err: expect.objectContaining({ message: 'EPERM' }) }),
      );
      expect(logRecords).toContainEqual(expect.objectContaining({ msg: 'Project deleted', projectId: project.id, agentSessions: null }));
    });

    it('logs a folder that fails to be removed, with the rows already deleted', async () => {
      const { deps, service } = setup();
      const project = await service.create('owner-1', { title: 'T', avenue: 'scorm' });
      deps.workspaces.remove.mockRejectedValue(new Error('EBUSY'));
      const logRecords = captureLog();

      await service.delete('owner-1', project.id, log);

      expect(deps.projects.delete).toHaveBeenCalledWith(project.id);
      expect(logRecords).toContainEqual(
        expect.objectContaining({ level: 40, projectId: project.id, err: expect.objectContaining({ message: 'EBUSY' }) }),
      );
      expect(deps.claims.held(project.id)).toBe(false);
    });
  });


  describe('removeLeftovers', () => {
    it('removes each folder with no project and no claim, and logs each by its id', async () => {
      const { deps, service } = setup();
      const kept = await service.create('owner-1', { title: 'Week 3 quiz', avenue: 'scorm' });
      deps.claims.claim('being-created', 'creating');
      deps.workspaces.projectIds.mockResolvedValue([kept.id, 'left-behind', 'being-created', 'also-left']);
      deps.workspaces.remove.mockClear();
      const logRecords = captureLog();

      await service.removeLeftovers();

      expect(deps.driver.deleteSessions.mock.calls).toEqual([['/data/projects/left-behind/workspace'], ['/data/projects/also-left/workspace']]);
      expect(deps.workspaces.remove.mock.calls).toEqual([['left-behind'], ['also-left']]);
      expect(logRecords).toContainEqual(expect.objectContaining({ level: 30, msg: 'Leftover project folder removed', projectId: 'left-behind' }));
      expect(logRecords).toContainEqual(expect.objectContaining({ level: 30, msg: 'Leftover project folder removed', projectId: 'also-left' }));
    });

    it("keeps a folder whose agent sessions can't be deleted, so the next start tries both again", async () => {
      const { deps, service } = setup();
      deps.workspaces.projectIds.mockResolvedValue(['sessions-locked', 'free']);
      deps.driver.deleteSessions.mockRejectedValueOnce(new Error('EPERM'));
      const logRecords = captureLog();

      await service.removeLeftovers();

      expect(deps.workspaces.remove.mock.calls).toEqual([['free']]);
      expect(logRecords).toContainEqual(
        expect.objectContaining({ level: 40, projectId: 'sessions-locked', err: expect.objectContaining({ message: 'EPERM' }) }),
      );
    });

    it('logs a folder that still cannot be removed and goes on to the next', async () => {
      const { deps, service } = setup();
      deps.workspaces.projectIds.mockResolvedValue(['locked', 'free']);
      deps.workspaces.remove.mockRejectedValueOnce(new Error('EBUSY'));
      const logRecords = captureLog();

      await service.removeLeftovers();

      expect(deps.workspaces.remove.mock.calls).toEqual([['locked'], ['free']]);
      expect(logRecords).toContainEqual(
        expect.objectContaining({ level: 40, projectId: 'locked', err: expect.objectContaining({ message: 'EBUSY' }) }),
      );
      expect(logRecords).toContainEqual(expect.objectContaining({ msg: 'Leftover project folder removed', projectId: 'free' }));
    });
  });
});
