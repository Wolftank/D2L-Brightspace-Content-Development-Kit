import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentDriver, AgentEvent, AgentSession, TurnErrorCode, TurnLimits, TurnResult } from '../agent/AgentDriver.js';
import { createScriptedAgentDriver, SCRIPTED_DEFAULT_MODEL, SUGGESTIONS } from '../agent/scripted.js';
import { createBuildsRepo } from '../db/builds.js';
import { createEventsRepo } from '../db/events.js';
import { createFilesRepo } from '../db/files.js';
import type { Db } from '../db/index.js';
import { createMessagesRepo, type MessagesRepo } from '../db/messages.js';
import { createSettingsRepo } from '../db/settings.js';
import { createProjectsRepo, type ProjectsRepo } from '../db/projects.js';
import { turns as turnsTable } from '../db/schema.js';
import { testDb } from '../db/test-db.js';
import { createTurnsRepo } from '../db/turns.js';
import { createUsersRepo } from '../db/users.js';
import { createMessageService } from '../services/messages.js';
import { createAvenueService } from '../services/avenues.js';
import { createBuildService } from '../services/builds.js';
import { createSettingsService, type SettingsService } from '../services/settings.js';
import { createWorkspaceService, type WorkspaceService } from '../services/workspaces.js';
import { createCdkTools } from '../tools/index.js';
import { createEventService, type EventService } from './events.js';
import { createRunner, type Runner } from './runner.js';
import { createSessionService, type SessionService } from './sessions.js';
import { createSuggestionStore } from './suggestions.js';
import { captureLog } from '../test/log.js';
import type { AgentSettings, Build as ApiBuild } from '@cdk/contract';
import { createProjectClaims } from '../services/claims.js';

/** A driver whose agent writes the request into out/notes.txt and replies "Done." */
function writingDriver(): Pick<AgentDriver, 'open'> {
  return {
    async open(req) {
      let sessionId = req.sessionId;
      const session: AgentSession = {
        get sessionId() {
          return sessionId;
        },
        send(input) {
          let resolveResult!: (result: TurnResult) => void;
          const result = new Promise<TurnResult>((resolve) => {
            resolveResult = resolve;
          });
          const notes = join(req.workspaceDir, 'out', 'notes.txt');
          const events = (async function* (): AsyncGenerator<AgentEvent> {
            if (input.text.includes('multi-message')) {
              yield { kind: 'message_start' };
              yield { kind: 'text_delta', text: 'I will write the notes.' };
            }
            yield { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: 'Writing notes.txt', category: 'writing' as const };
            await fs.writeFile(notes, input.text);
            yield { kind: 'tool_end', callId: 'call-1', ok: true };
            yield { kind: 'message_start' };
            yield { kind: 'text_delta', text: 'Done.' };
            sessionId = 'agent-session-1';
            resolveResult({ status: 'completed', sessionId, text: 'Done.', usage: { steps: 2 } });
          })();
          return { events, result };
        },
        async close() {},
      };
      return session;
    },
  };
}

/**
 * A driver whose agent writes a request for a draft into out/draft.txt, calls
 * `working`, and works until cancelled; any other request it writes into
 * out/notes.txt and completes. `openedWith` collects each session's opening id.
 */
function draftingDriver(openedWith: Array<string | null>, working: () => void): Pick<AgentDriver, 'open'> {
  return {
    async open(req) {
      openedWith.push(req.sessionId);
      let sessionId = req.sessionId;
      return {
        get sessionId() {
          return sessionId;
        },
        send(input, _settings, _limits, signal) {
          let resolveResult!: (result: TurnResult) => void;
          const result = new Promise<TurnResult>((resolve) => {
            resolveResult = resolve;
          });
          const events = (async function* (): AsyncGenerator<AgentEvent> {
            sessionId ??= 'agent-session-1';
            const file = input.text.includes('draft') ? 'draft.txt' : 'notes.txt';
            yield { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: `Writing ${file}`, category: 'writing' as const };
            await fs.writeFile(join(req.workspaceDir, 'out', file), input.text);
            yield { kind: 'tool_end', callId: 'call-1', ok: true };
            if (file === 'draft.txt') {
              working();
              await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
              resolveResult({ status: 'cancelled', sessionId, text: '' });
              return;
            }
            yield { kind: 'text_delta', text: 'Done.' };
            resolveResult({ status: 'completed', sessionId, text: 'Done.' });
          })();
          return { events, result };
        },
        async close() {},
      };
    },
  };
}

/**
 * A driver that records the settings each turn is sent with, in `sent`, and
 * replies "Done." A request containing "hold" waits for `release` before it
 * replies; `holding` resolves once it is waiting. `opened` counts the
 * sessions it opens.
 */
function recordingDriver() {
  const sent: AgentSettings[] = [];
  let opened = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markHolding!: () => void;
  const holding = new Promise<void>((resolve) => {
    markHolding = resolve;
  });
  const driver: Pick<AgentDriver, 'open'> = {
    async open(req) {
      opened++;
      return {
        sessionId: req.sessionId,
        send(input, settings) {
          sent.push(settings);
          let resolveResult!: (result: TurnResult) => void;
          const result = new Promise<TurnResult>((resolve) => {
            resolveResult = resolve;
          });
          const events = (async function* (): AsyncGenerator<AgentEvent> {
            if (input.text.includes('hold')) {
              markHolding();
              await released;
            }
            yield { kind: 'text_delta', text: 'Done.' };
            resolveResult({ status: 'completed', sessionId: 'agent-session-1', text: 'Done.' });
          })();
          return { events, result };
        },
        async close() {},
      };
    },
  };
  return { driver, sent, opened: () => opened, holding, release };
}

const STEP_COST_USD = 1;

/**
 * A driver whose agent takes the number of steps its request asks for, such
 * as "Take 3 steps", at `STEP_COST_USD` a step, and stops at the turn's
 * limits the way the SDK does: before a step past `maxSteps`, and after the
 * step whose cost passes `maxBudgetUsd`.
 */
function steppingDriver(): Pick<AgentDriver, 'open'> {
  return {
    async open(req) {
      const session: AgentSession = {
        sessionId: req.sessionId,
        send(input, _settings, limits) {
          const wanted = Number(/Take (\d+) steps?/.exec(input.text)?.[1] ?? 1);
          let resolveResult!: (result: TurnResult) => void;
          const result = new Promise<TurnResult>((resolve) => {
            resolveResult = resolve;
          });
          const stopped = (code: TurnErrorCode, steps: number): TurnResult => ({
            status: 'failed',
            sessionId: null,
            text: '',
            error: { code, message: `The SDK stopped the turn after ${steps} steps` },
            usage: { steps, costUsd: steps * STEP_COST_USD },
          });
          const events = (async function* (): AsyncGenerator<AgentEvent> {
            let steps = 0;
            while (steps < wanted) {
              if (steps === limits.maxSteps) {
                resolveResult(stopped('max_steps_exceeded', steps));
                return;
              }
              steps++;
              yield { kind: 'status', text: `Step ${steps}`, category: 'other' as const };
              if (limits.maxBudgetUsd !== undefined && steps * STEP_COST_USD > limits.maxBudgetUsd) {
                resolveResult(stopped('max_budget_exceeded', steps));
                return;
              }
            }
            yield { kind: 'text_delta', text: 'Done.' };
            resolveResult({ status: 'completed', sessionId: null, text: 'Done.', usage: { steps, costUsd: steps * STEP_COST_USD } });
          })();
          return { events, result };
        },
        async close() {},
      };
      return session;
    },
  };
}

describe('runner, end to end', () => {
  let dataDir: string;
  let db: Db;
  let projects: ProjectsRepo;
  let messages: MessagesRepo;
  let events: EventService;
  let workspaces: WorkspaceService;
  let sessions: SessionService;
  let runner: Runner;
  let settings: SettingsService;
  let ownerId: string;
  let projectId: string;

  function queueTurn(turnId: string, status: 'queued' | 'running' = 'queued', text = `Request for ${turnId}`): void {
    const messageId = `message-${turnId}`;
    messages.create({
      id: messageId,
      projectId,
      role: 'instructor',
      content: [{ type: 'text', text }],
      turnId,
    });
    db.insert(turnsTable).values({ id: turnId, projectId, messageId, status }).run();
  }

  function turnRow(turnId: string) {
    return db.select().from(turnsTable).all().find((turn) => turn.id === turnId)!;
  }

  /** Runs turns with `driver`'s agent, capped by `turnLimits`. */
  function useAgent(driver: Pick<AgentDriver, 'open'>, turnLimits: TurnLimits, maxTurnMinutes = 60): void {
    const builds = createBuildService({ builds: createBuildsRepo(db), projects, workspaces, events });
    const avenues = createAvenueService({ projects, workspaces, turns: createTurnsRepo(db), events, claims: createProjectClaims() });
    const suggestions = createSuggestionStore();
    sessions = createSessionService({ projects, workspaces, driver, tools: (id) => createCdkTools({ projects, avenues, workspaces, builds, suggestions }, id) });
    runner = createRunner({ turns: createTurnsRepo(db), messages, files: createFilesRepo(db), events, sessions, workspaces, builds, suggestions, projects, settings, turnLimits, maxTurnMinutes });
  }

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(join(tmpdir(), 'cdk-runner-'));
    db = testDb();
    projects = createProjectsRepo(db);
    messages = createMessagesRepo(db);
    events = createEventService(createEventsRepo(db));
    workspaces = createWorkspaceService({ dataDir });
    settings = createSettingsService({ settings: createSettingsRepo(db), driver: createScriptedAgentDriver() });
    useAgent(writingDriver(), { maxSteps: 60, maxBudgetUsd: 10 });

    ownerId = createUsersRepo(db).ensureLocalUser().id;
    projectId = projects.create({ id: 'project-1', ownerId, title: 'Cell division practice', avenue: 'scorm' }).id;
    await workspaces.create(projectId, 'scorm');
  });

  afterEach(async () => {
    await sessions.close(projectId);
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('stores the progress, reply, build, and session id of a turn that changed the output', async () => {
    queueTurn('turn-1');

    await runner.executeTurn('turn-1');

    const stored = events.after(projectId, 0);
    expect(stored.map((event) => event.kind)).toEqual([
      'turn.started',
      'tool.started',
      'tool.finished',
      'message.delta',
      'message.completed',
      'turn.status',
      'build.created',
      'build.updated',
      'turn.completed',
    ]);
    const turn = turnRow('turn-1');
    expect(turn).toMatchObject({ status: 'completed', usage: { steps: 2 } });
    expect(messages.get(turn.replyId!)?.content).toEqual([{ type: 'text', text: 'Done.' }]);

        const build = (stored.at(-2)!.payload as { build: ApiBuild }).build;
    expect(build.turnId).toBe('turn-1');
    expect(build.outputHash).toBe(await workspaces.hashOutput(projectId));
    expect(build.qa).toMatchObject({ passed: expect.any(Boolean), findings: expect.any(Array) });
    expect(createBuildsRepo(db).listByProject(projectId)).toHaveLength(1);
    expect(projects.getById(projectId)?.sessionId).toBe('agent-session-1');
  });


  describe('for a content topic, with the scripted agent', () => {
    beforeEach(async () => {
      useAgent(createScriptedAgentDriver(), { maxSteps: 60, maxBudgetUsd: 10 });
      const ownerId = createUsersRepo(db).ensureLocalUser().id;
      projectId = projects.create({ id: 'topic-1', ownerId, title: 'Lab safety orientation', avenue: 'topic' }).id;
      await workspaces.create(projectId, 'topic');
    });

    it('builds a ready topic checked in topic mode, then version 2 for a follow-up', async () => {
      queueTurn('turn-1', 'queued', 'Create a lab safety orientation');
      await runner.executeTurn('turn-1');
      queueTurn('turn-2', 'queued', 'Add the safety contract to the instructor notes [follow-up]');
      await runner.executeTurn('turn-2');

      const stored = createBuildsRepo(db).listByProject(projectId);
      expect(stored.map(({ version, status, avenue, turnId }) => ({ version, status, avenue, turnId }))).toEqual([
        { version: 1, status: 'ready', avenue: 'topic', turnId: 'turn-1' },
        { version: 2, status: 'ready', avenue: 'topic', turnId: 'turn-2' },
      ]);
      expect(stored.flatMap((build) => build.qa!.findings).filter((f) => f.rule.startsWith('scorm/'))).toEqual([]);
      const secondPage = await fs.readFile(join(workspaces.buildPathFor(projectId, '2'), 'index.html'), 'utf8');
      expect(secondPage).toContain('safety contract');
      expect(events.after(projectId, 0).map((event) => event.kind)).not.toContain('project.updated');
    });

    it('fails the build of a topic the QA gate rejects with qa_failed and its topic findings', async () => {
      queueTurn('turn-1', 'queued', 'Create a lab safety orientation [qa-fail]');
      await runner.executeTurn('turn-1');

      const [build] = createBuildsRepo(db).listByProject(projectId);
      expect(build).toMatchObject({ version: 1, status: 'failed', avenue: 'topic', error: { code: 'qa_failed' } });
      expect(build!.qa!.findings).toContainEqual(expect.objectContaining({ rule: 'topic/no-static-script-src', severity: 'error' }));
      expect(turnRow('turn-1').status).toBe('completed');
    });
  });

  describe('suggestions, with the scripted agent', () => {
    beforeEach(() => {
      useAgent(createScriptedAgentDriver(), { maxSteps: 60, maxBudgetUsd: 10 });
    });

    async function run(turnId: string, text: string): Promise<void> {
      queueTurn(turnId, 'queued', text);
      await runner.executeTurn(turnId);
    }

    const storedSuggestions = () => createBuildsRepo(db).listByProject(projectId).map((build) => build.suggestions);

    it('stores the suggestions recorded in a request with its build, and the next build replaces them with an empty list', async () => {
      await run('turn-1', 'Create a workplace safety quiz with design suggestions');
      await run('turn-2', 'Add two questions [follow-up]');

      expect(storedSuggestions()).toEqual([SUGGESTIONS, []]);
      const stored = events.after(projectId, 0);
      expect(stored.filter((event) => event.kind === 'build.created').map((event) => (event.payload as { build: ApiBuild }).build.suggestions)).toEqual([SUGGESTIONS, []]);
      expect(stored.find((event) => event.kind === 'tool.started')?.payload).toMatchObject({ name: 'mcp__cdk__record_suggestions', summary: 'Noting suggestions', category: 'checking' });
    }, 30_000);

    it('drops suggestions recorded in a request that makes no build, so a later build does not get them', async () => {
      await run('turn-1', 'Create a workplace safety quiz');
      await run('turn-2', 'Create a workplace safety quiz with design suggestions');
      await run('turn-3', 'Add two questions [follow-up]');

      expect(storedSuggestions()).toEqual([[], []]);
    }, 30_000);

    it('drops suggestions recorded in a cancelled request', async () => {
      await run('turn-1', 'Create a workplace safety quiz with design suggestions [cancelled]');
      await run('turn-2', 'Create a workplace safety quiz');

      expect(turnRow('turn-1').status).toBe('cancelled');
      expect(storedSuggestions()).toEqual([[]]);
    });

    it('never changes the QA result or status of a build', async () => {
      await run('turn-1', 'Create a workplace safety quiz with design suggestions [qa-fail]');
      await run('turn-2', 'Create a workplace safety quiz');
      await run('turn-3', 'Create a workplace safety quiz [qa-fail]');
      await run('turn-4', 'Create a workplace safety quiz with design suggestions [follow-up]');

      const [failedWith, ready, failedWithout, readyWith] = createBuildsRepo(db).listByProject(projectId);
      expect(failedWith!.suggestions).toEqual(SUGGESTIONS);
      expect(failedWithout!.suggestions).toEqual([]);
      expect(failedWith).toMatchObject({ status: failedWithout!.status, qa: failedWithout!.qa, error: failedWithout!.error });
      expect(failedWith).toMatchObject({ status: 'failed', error: { code: 'qa_failed' } });
      expect(ready).toMatchObject({ status: 'ready', suggestions: [] });
      expect(readyWith).toMatchObject({ status: 'ready', qa: { passed: true }, suggestions: SUGGESTIONS });
    }, 30_000);
  });

  describe('for a project with no avenue, with the scripted agent', () => {
    beforeEach(async () => {
      useAgent(createScriptedAgentDriver(), { maxSteps: 60, maxBudgetUsd: 10 });
      const ownerId = createUsersRepo(db).ensureLocalUser().id;
      projectId = projects.create({ id: 'unpicked-1', ownerId, title: 'Cell division practice' }).id;
      await workspaces.create(projectId, null);
    });

    it.each([
      ['Create a workplace safety quiz', 'scorm'],
      ['Create a lesson with separate student and instructor views', 'topic'],
    ] as const)('sets the avenue from the request, builds it, and keeps it for the next request: %s', async (text, avenue) => {
      queueTurn('turn-1', 'queued', text);
      await runner.executeTurn('turn-1');
      queueTurn('turn-2', 'queued', 'Add to it [follow-up]');
      await runner.executeTurn('turn-2');

      expect(projects.getById(projectId)?.avenue).toBe(avenue);
      const kinds = events.after(projectId, 0).map((event) => event.kind);
      expect(kinds.filter((kind) => kind === 'project.updated')).toHaveLength(1);
      expect(kinds.indexOf('project.updated')).toBeLessThan(kinds.indexOf('build.created'));
      const stored = createBuildsRepo(db).listByProject(projectId);
      expect(stored.map((build) => [build.version, build.status, build.avenue])).toEqual([
        [1, 'ready', avenue],
        [2, 'ready', avenue],
      ]);
    }, 15_000);
  });

  it('creates no build for a turn that leaves the output unchanged', async () => {
    useAgent(steppingDriver(), { maxSteps: 60, maxBudgetUsd: 10 });
    queueTurn('reply-only', 'queued', 'Take 1 step');

    await runner.executeTurn('reply-only');

    expect(turnRow('reply-only').status).toBe('completed');
    expect(createBuildsRepo(db).listByProject(projectId)).toEqual([]);
    expect(events.after(projectId, 0).map((event) => event.kind)).not.toContain('build.created');
  });

  it('stores separate ordered replies around tool calls for history and event replay', async () => {
    queueTurn('multi-message');
    await runner.executeTurn('multi-message');
    const stored = events.after(projectId, 0);
    const deltas = stored.filter(event => event.kind === 'message.delta').map(event => event.payload as { messageId: string; text: string });
    const completed = stored.filter(event => event.kind === 'message.completed').map(event => (event.payload as { message: { id: string; seq: number } }).message);
    expect(deltas.map(delta => delta.text)).toEqual(['I will write the notes.', 'Done.']);
    expect(completed.map(message => message.id)).toEqual(deltas.map(delta => delta.messageId));
    expect(completed.map(message => message.seq)).toEqual([2, 3]);
    const reopened = createMessagesRepo(db);
    expect(completed.map(message => reopened.get(message.id)?.content)).toEqual([
      [{ type: 'text', text: 'I will write the notes.' }], [{ type: 'text', text: 'Done.' }],
    ]);
    expect(turnRow('multi-message').replyId).toBe(completed[1]!.id);
    const history = createMessageService({ projects, messages: reopened });
    const ownerId = projects.getById(projectId)!.ownerId;
    const firstPage = history.list(ownerId, projectId, { limit: 2 });
    expect(firstPage.items.map(message => message.role)).toEqual(['instructor', 'agent']);
    expect(firstPage.items[0]!.turn?.status).toBe('completed');
    const nextPage = history.list(ownerId, projectId, { limit: 2, cursor: Number(firstPage.nextCursor) });
    expect(nextPage.items.map(message => message.id)).toEqual([completed[1]!.id]);
    expect(nextPage.nextCursor).toBeUndefined();
  });

  it('fails interrupted turns on startup, keeping their messages and output, then runs the next turn', async () => {
    queueTurn('queued');
    queueTurn('running', 'running');
    const leftover = join(workspaces.pathFor(projectId), 'out', 'leftover.txt');
    await fs.writeFile(leftover, 'written before the app closed');

    runner.failInterrupted();

    for (const turnId of ['queued', 'running']) {
      expect(turnRow(turnId)).toMatchObject({ status: 'failed', error: { code: 'interrupted' } });
      expect(turnRow(turnId).finishedAt).toBeTypeOf('number');
      expect(messages.get(`message-${turnId}`)).toBeDefined();
    }
    expect(events.after(projectId, 0).map((event) => event.kind)).toEqual(['turn.failed', 'turn.failed']);
    expect(await fs.readFile(leftover, 'utf8')).toBe('written before the app closed');

    queueTurn('next');
    await runner.executeTurn('next');

    expect(turnRow('next').status).toBe('completed');
    const active = db
      .select()
      .from(turnsTable)
      .where(inArray(turnsTable.status, ['queued', 'running']))
      .all();
    expect(active).toEqual([]);
  });

  it.each([
    ['step', { maxSteps: 3, maxBudgetUsd: 10 }, 'max_steps_exceeded', 'The request needed more steps than allowed.'],
    ['spending', { maxSteps: 60, maxBudgetUsd: 2.5 }, 'max_budget_exceeded', 'The request reached its spending limit.'],
  ] as const)('ends a turn at its %s limit with the plain message and a smaller request as the next step, then runs the next request', async (_limit, turnLimits, code, message) => {
    useAgent(steppingDriver(), turnLimits);
    queueTurn('too-big', 'queued', 'Take 5 steps');

    await runner.executeTurn('too-big');

    const error = { code, message, nextStep: 'smaller_request' };
    expect(turnRow('too-big')).toMatchObject({ status: 'failed', error });
    expect(events.after(projectId, 0).at(-1)).toMatchObject({ kind: 'turn.failed', payload: { error } });

    queueTurn('smaller', 'queued', 'Take 2 steps');
    await runner.executeTurn('smaller');

    expect(turnRow('smaller')).toMatchObject({ status: 'completed', usage: { steps: 2 } });
  });

  it('ends a turn at its time limit with time_limit_exceeded and keeps changes made so far', async () => {
    const slowDriver: Pick<AgentDriver, 'open'> = {
      async open(req) {
        return {
          sessionId: req.sessionId,
          send(_input, _settings, _limits, signal) {
            let resolveResult!: (result: TurnResult) => void;
            const result = new Promise<TurnResult>((resolve) => { resolveResult = resolve; });
            const events = (async function* (): AsyncGenerator<AgentEvent> {
              yield { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: 'Writing notes.txt', category: 'writing' as const };
              await fs.writeFile(join(req.workspaceDir, 'out', 'notes.txt'), 'partial work');
              yield { kind: 'tool_end', callId: 'call-1', ok: true };
              await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
              resolveResult({ status: 'cancelled', sessionId: null, text: '', usage: { steps: 1 } });
            })();
            return { events, result };
          },
          async close() {},
        };
      },
    };
    useAgent(slowDriver, { maxSteps: 60, maxBudgetUsd: 10 }, 0.01);
    queueTurn('slow', 'queued', 'Do something slow');

    await runner.executeTurn('slow');

    const error = { code: 'time_limit_exceeded', message: 'The request ran longer than allowed. Changes made so far are kept.', nextStep: 'smaller_request' };
    expect(turnRow('slow')).toMatchObject({ status: 'failed', error });
    expect(events.after(projectId, 0).at(-1)).toMatchObject({ kind: 'turn.failed', payload: { error } });
    expect(await fs.readFile(join(workspaces.pathFor(projectId), 'out', 'notes.txt'), 'utf8')).toBe('partial work');
  });

  describe('cancelling', () => {
    let openedWith: Array<string | null>;
    let working: Promise<void>;

    beforeEach(() => {
      openedWith = [];
      let markWorking!: () => void;
      working = new Promise((resolve) => {
        markWorking = resolve;
      });
      useAgent(draftingDriver(openedWith, markWorking), { maxSteps: 60, maxBudgetUsd: 10 });
    });

    it('stops a running turn and keeps its output for the next completed turn to build, in the same agent session', async () => {
      queueTurn('stopped', 'queued', 'Write a draft');

      const ended = runner.executeTurn('stopped');
      await working;
      runner.cancel('stopped');
      await ended;

      expect(turnRow('stopped')).toMatchObject({ status: 'cancelled', error: null, replyId: null });
      expect(turnRow('stopped').finishedAt).toBeTypeOf('number');
      expect(events.after(projectId, 0).map((event) => event.kind)).toEqual(['turn.started', 'tool.started', 'tool.finished', 'turn.cancelled']);
      expect(createBuildsRepo(db).listByProject(projectId)).toEqual([]);
      expect(projects.getById(projectId)?.sessionId).toBe('agent-session-1');
      expect(await fs.readFile(join(workspaces.pathFor(projectId), 'out', 'draft.txt'), 'utf8')).toBe('Write a draft');

      queueTurn('follow-up', 'queued', 'Now add notes');
      await runner.executeTurn('follow-up');

      expect(turnRow('follow-up').status).toBe('completed');
      expect(openedWith).toEqual([null, 'agent-session-1']);
      const builds = createBuildsRepo(db).listByProject(projectId);
      expect(builds).toHaveLength(1);
      expect(builds[0]!.outputHash).toBe(await workspaces.hashOutput(projectId));
    });

    it('ends a queued turn cancelled, so the runner never starts it', async () => {
      queueTurn('queued', 'queued', 'Write a draft');

      runner.cancel('queued');
      await runner.executeTurn('queued');

      expect(turnRow('queued')).toMatchObject({ status: 'cancelled', startedAt: null });
      expect(events.after(projectId, 0).map((event) => event.kind)).toEqual(['turn.cancelled']);
      expect(openedWith).toEqual([]);
    });

    it('ends a turn at its time limit with time_limit_exceeded and keeps its output for the next turn', async () => {
      useAgent(draftingDriver(openedWith, () => {}), { maxSteps: 60, maxBudgetUsd: 10 }, 0.01);
      queueTurn('timed-out', 'queued', 'Write a draft');

      await runner.executeTurn('timed-out');

      const error = { code: 'time_limit_exceeded', message: 'The request ran longer than allowed. Changes made so far are kept.', nextStep: 'smaller_request' };
      expect(turnRow('timed-out')).toMatchObject({ status: 'failed', error });
      expect(createBuildsRepo(db).listByProject(projectId)).toEqual([]);

      useAgent(draftingDriver(openedWith, () => {}), { maxSteps: 60, maxBudgetUsd: 10 });
      queueTurn('follow-up', 'queued', 'Now add notes');
      await runner.executeTurn('follow-up');

      expect(turnRow('follow-up').status).toBe('completed');
      expect(openedWith).toEqual([null, 'agent-session-1']);
      expect(createBuildsRepo(db).listByProject(projectId)).toHaveLength(1);
    });

    it('cancels the running turn when the back end shuts down, so the next start leaves it cancelled, not interrupted', async () => {
      queueTurn('at-shutdown', 'queued', 'Write a draft');

      void runner.executeTurn('at-shutdown');
      await working;
      await runner.cancelAll();
      await sessions.closeAll();
      runner.failInterrupted();

      expect(turnRow('at-shutdown')).toMatchObject({ status: 'cancelled', error: null });
      expect(events.after(projectId, 0).map((event) => event.kind).at(-1)).toBe('turn.cancelled');
      expect(projects.getById(projectId)?.sessionId).toBe('agent-session-1');
    });
  });

  describe("the instructor's settings", () => {
    it("runs a change made while the project's session is open on the session's next request", async () => {
      const agent = recordingDriver();
      useAgent(agent.driver, { maxSteps: 60, maxBudgetUsd: 10 });
      queueTurn('turn-1');
      await runner.executeTurn('turn-1');

      await settings.update(ownerId, { model: 'quick', effort: 'low' });
      queueTurn('turn-2');
      await runner.executeTurn('turn-2');

      expect(agent.sent).toEqual([
        { model: SCRIPTED_DEFAULT_MODEL, effort: null },
        { model: 'quick', effort: 'low' },
      ]);
      expect(agent.opened()).toBe(1);
    });

    it('finishes a running request on the settings it started with', async () => {
      const agent = recordingDriver();
      useAgent(agent.driver, { maxSteps: 60, maxBudgetUsd: 10 });
      queueTurn('turn-1', 'queued', 'Request to hold');
      const running = runner.executeTurn('turn-1');
      await agent.holding;

      await settings.update(ownerId, { model: 'standard', effort: 'max' });
      agent.release();
      await running;
      queueTurn('turn-2');
      await runner.executeTurn('turn-2');

      expect(turnRow('turn-1').status).toBe('completed');
      expect(agent.sent).toEqual([
        { model: SCRIPTED_DEFAULT_MODEL, effort: null },
        { model: 'standard', effort: 'max' },
      ]);
    });
  });

  describe('its log', () => {
    const REQUEST = 'Create a practice set on cell division for my biology students.';

    /** A driver whose agent ends every turn with `result` and no events. */
    function endingDriver(result: TurnResult): Pick<AgentDriver, 'open'> {
      return {
        async open(req) {
          return {
            sessionId: req.sessionId,
            send: () => ({ events: (async function* (): AsyncGenerator<AgentEvent> {})(), result: Promise.resolve(result) }),
            async close() {},
          };
        },
      };
    }

    it("logs a completed turn and its build under the project's and turn's IDs, with message text only at debug", async () => {
      const info = captureLog('info');
      const debug = captureLog('debug');
      queueTurn('turn-1', 'queued', REQUEST);

      await runner.executeTurn('turn-1');

      const ids = { projectId, turnId: 'turn-1' };
      expect(info.map(({ msg }) => msg)).toEqual(['Turn started', 'Build created', 'Build checked', 'Turn completed']);
      expect(info).toEqual([
        expect.objectContaining({ ...ids, level: 30, msg: 'Turn started' }),
        expect.objectContaining({ ...ids, buildId: expect.any(String), version: 1, msg: 'Build created' }),
        expect.objectContaining({ ...ids, buildId: expect.any(String), status: expect.any(String), qaPassed: expect.any(Boolean), msg: 'Build checked' }),
        expect.objectContaining({ ...ids, usage: { steps: 2 }, msg: 'Turn completed' }),
      ]);
      expect(JSON.stringify(info)).not.toContain(REQUEST);
      expect(JSON.stringify(info)).not.toContain('Done.');
      expect(debug).toContainEqual(expect.objectContaining({ ...ids, level: 20, msg: 'Instructor message', text: REQUEST }));
      expect(debug).toContainEqual(expect.objectContaining({ ...ids, level: 20, msg: 'Agent reply', text: 'Done.' }));
    });

    it('logs a failed turn with its code and the technical detail the instructor does not see', async () => {
      const records = captureLog('info');
      useAgent(steppingDriver(), { maxSteps: 2, maxBudgetUsd: 10 });
      queueTurn('limited', 'queued', 'Take 3 steps');

      await runner.executeTurn('limited');

      expect(records).toContainEqual(
        expect.objectContaining({
          level: 50,
          msg: 'Turn failed',
          projectId,
          turnId: 'limited',
          code: 'max_steps_exceeded',
          err: 'The SDK stopped the turn after 2 steps',
        }),
      );
    });

    it('logs a cancelled turn', async () => {
      const records = captureLog('info');
      useAgent(endingDriver({ status: 'cancelled', sessionId: null, text: '', usage: { steps: 1 } }), { maxSteps: 60, maxBudgetUsd: 10 });
      queueTurn('stopped');

      await runner.executeTurn('stopped');

      expect(records.map(({ msg }) => msg)).toEqual(['Turn started', 'Turn cancelled']);
      expect(records.at(-1)).toMatchObject({ projectId, turnId: 'stopped', usage: { steps: 1 } });
    });

    it('logs each turn failed at startup because the back end stopped while it ran', () => {
      const records = captureLog('info');
      queueTurn('running', 'running');

      runner.failInterrupted();

      expect(records).toEqual([expect.objectContaining({ level: 40, projectId, turnId: 'running', code: 'interrupted' })]);
    });
  });
});
