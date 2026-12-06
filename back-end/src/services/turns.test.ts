import { describe, expect, it, vi } from 'vitest';
import type { File, Message, Project, Turn } from '../db/schema.js';
import type { QueueTurnInput, QueueTurnResult } from '../db/turns.js';
import { FilesNotInProject, NotFound, ProjectChanging, TurnActive } from '../errors.js';
import { log } from '../log.js';
import { createProjectClaims } from './claims.js';
import { createTurnService, type TurnServiceDeps } from './turns.js';

const CONTENT = [{ type: 'text' as const, text: 'Build a self-check on mitosis' }];

function setup(queueResult?: (input: QueueTurnInput) => QueueTurnResult) {
  const deps = {
    projects: {
      get: vi.fn((ownerId: string, id: string) => (ownerId === 'owner-1' && id === 'project-1' ? ({ id } as Project) : undefined)),
    },
    turns: {
      get: vi.fn((): Turn | undefined => undefined),
      queue: vi.fn(
        queueResult ??
          ((input: QueueTurnInput): QueueTurnResult => ({
            message: { id: input.messageId, turnId: input.turnId, content: input.content } as Message,
            turn: { id: input.turnId, messageId: input.messageId, status: 'queued' } as Turn,
          })),
      ),
    },
    files: {
      findInProject: vi.fn((projectId: string, ids: string[]) =>
        projectId === 'project-1' ? ids.filter((id) => id.startsWith('file-')).map((id) => ({ id, projectId }) as File) : [],
      ),
    },
    runner: { executeTurn: vi.fn(async () => {}), cancel: vi.fn() },
    claims: createProjectClaims(),
  } satisfies TurnServiceDeps;
  return { deps, service: createTurnService(deps) };
}

describe('turn service', () => {
  it('queues the message and turn under fresh ids, then hands the turn to the runner once', () => {
    const { deps, service } = setup();

    const started = service.start('owner-1', 'project-1', CONTENT, log);

    const input = deps.turns.queue.mock.calls[0]![0];
    expect(input).toMatchObject({ projectId: 'project-1', content: CONTENT });
    expect(input.turnId).not.toBe(input.messageId);
    expect(started).toEqual({
      message: { id: input.messageId, turnId: input.turnId, content: CONTENT },
      turn: { id: input.turnId, messageId: input.messageId, status: 'queued' },
    });
    expect(deps.runner.executeTurn).toHaveBeenCalledOnce();
    expect(deps.runner.executeTurn).toHaveBeenCalledWith(input.turnId);
  });

  it('throws TurnActive with the active turn and hands nothing to the runner', () => {
    const { deps, service } = setup(() => ({ active: { id: 'turn-running' } as Turn }));

    expect(() => service.start('owner-1', 'project-1', CONTENT, log)).toThrow(new TurnActive('turn-running'));
    expect(deps.runner.executeTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['another owner', 'owner-2', 'project-1'],
    ['an unknown project', 'owner-1', 'missing'],
  ])('throws NotFound for %s without queueing anything', (_case, ownerId, projectId) => {
    const { deps, service } = setup();

    expect(() => service.start(ownerId, projectId, CONTENT, log)).toThrow(NotFound);
    expect(deps.turns.queue).not.toHaveBeenCalled();
    expect(deps.runner.executeTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['an avenue change', 'changing_avenue' as const, ProjectChanging],
    ['a delete', 'deleting' as const, NotFound],
  ])('is refused while %s holds the project, without queueing anything', (_case, work, refusal) => {
    const { deps, service } = setup();
    deps.claims.claim('project-1', work);

    expect(() => service.start('owner-1', 'project-1', CONTENT, log)).toThrow(refusal);
    expect(deps.turns.queue).not.toHaveBeenCalled();
  });

  it('queues while a file is being uploaded to the project', () => {
    const { deps, service } = setup();
    deps.claims.claim('project-1', 'uploading');

    service.start('owner-1', 'project-1', CONTENT, log);

    expect(deps.turns.queue).toHaveBeenCalledOnce();
  });

  it("queues file blocks that name the project's files", () => {
    const { deps, service } = setup();
    const content = [...CONTENT, { type: 'file' as const, fileId: 'file-1' }, { type: 'file' as const, fileId: 'file-2' }];

    service.start('owner-1', 'project-1', content, log);

    expect(deps.files.findInProject).toHaveBeenCalledWith('project-1', ['file-1', 'file-2']);
    expect(deps.turns.queue.mock.calls[0]![0].content).toEqual(content);
  });

  it('throws FilesNotInProject naming each file outside the project, without queueing anything', () => {
    const { deps, service } = setup();
    const content = [...CONTENT, { type: 'file' as const, fileId: 'file-1' }, { type: 'file' as const, fileId: 'elsewhere' }];

    expect(() => service.start('owner-1', 'project-1', content, log)).toThrow(new FilesNotInProject(['elsewhere']));
    expect(deps.turns.queue).not.toHaveBeenCalled();
    expect(deps.runner.executeTurn).not.toHaveBeenCalled();
  });
});
