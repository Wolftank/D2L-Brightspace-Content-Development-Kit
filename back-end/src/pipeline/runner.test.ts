import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSession, TurnResult } from '../agent/AgentDriver.js';
import type { CreateMessageInput } from '../db/messages.js';
import type { Event, File, Message, Project, Turn } from '../db/schema.js';
import type { FinishTurnInput } from '../db/turns.js';
import { WorkspaceMissing } from '../errors.js';
import type { Build as ApiBuild, BuildSuggestion } from '@cdk/contract';
import type { AppendEventInput } from './events.js';
import { createRunner, TURN_ERRORS, type RunnerDeps } from './runner.js';
import type { BuildDetails } from '../services/builds.js';
import { createSuggestionStore } from './suggestions.js';
import { captureLog } from '../test/log.js';

const INSTRUCTOR_MESSAGE: Message = {
  id: 'message-1',
  projectId: 'project-1',
  seq: 1,
  role: 'instructor',
  content: [{ type: 'text', text: 'Build a self-check on mitosis' }],
  turnId: 'turn-1',
  createdAt: 1,
};

const TURN_LIMITS = { maxSteps: 60, maxBudgetUsd: 10 };

const SETTINGS = { model: 'claude-sonnet-5-5', effort: 'high' as const };

const COMPLETED: TurnResult = {
  status: 'completed',
  sessionId: 'session-1',
  text: 'Built a five-question self-check.',
  usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.5, steps: 3 },
};

const CRITERIA: BuildSuggestion = { framework: 'tilt', principle: 'Criteria', suggestion: 'Name what a strong answer includes.', reason: 'Students do better when they see the criteria first.' };
const ENGAGEMENT: BuildSuggestion = { framework: 'udl', principle: 'Engagement', suggestion: 'Open with a real case.', reason: 'A relevant case recruits interest.' };

/** A session whose turn records `suggestions` while it runs, then ends with `result`. */
function suggestingSession(record: () => void, result: TurnResult): AgentSession {
  return {
    sessionId: null,
    send: () => ({
      events: (async function* () {
        record();
        yield { kind: 'text_delta' as const, text: 'Done.' };
      })(),
      result: Promise.resolve(result),
    }),
    close: async () => {},
  };
}

function queuedTurn(id: string): Turn {
  return {
    id,
    projectId: 'project-1',
    messageId: INSTRUCTOR_MESSAGE.id,
    replyId: null,
    status: 'queued',
    startedAt: null,
    finishedAt: null,
    error: null,
    usage: null,
  };
}

function scriptedSession(events: AgentEvent[], result: TurnResult | Promise<TurnResult>) {
  const signals: AbortSignal[] = [];
  const session = {
    sessionId: null,
    send: vi.fn((_input, _settings, _limits, signal: AbortSignal) => {
      signals.push(signal);
      return {
        events: (async function* () {
          yield* events;
        })(),
        result: Promise.resolve(result),
      };
    }),
    close: vi.fn(async () => {}),
  } satisfies AgentSession;
  return { session, signals };
}

function setup(options: { session?: AgentSession; hashes?: string[]; suggestions?: ReturnType<typeof createSuggestionStore> } = {}) {
  const turns = new Map([['turn-1', queuedTurn('turn-1')]]);
  const appended: AppendEventInput[] = [];
  const replies: CreateMessageInput[] = [];
  const finished: Array<{ id: string; input: FinishTurnInput }> = [];
  const hashes = [...(options.hashes ?? ['before', 'after'])];
  const session = options.session ?? scriptedSession([], COMPLETED).session;

  const deps = {
    turns: {
      start: vi.fn((id: string) => {
        const turn = turns.get(id);
        if (!turn || turn.status !== 'queued') return undefined;
        const running = { ...turn, status: 'running' as const, startedAt: 2 };
        turns.set(id, running);
        return running;
      }),
      finish: vi.fn((id: string, input: FinishTurnInput) => {
        finished.push({ id, input });
        return { ...turns.get(id)!, ...input };
      }),
      cancelQueued: vi.fn((id: string): Turn | undefined => {
        const turn = turns.get(id);
        if (!turn || turn.status !== 'queued') return undefined;
        const cancelled = { ...turn, status: 'cancelled' as const, finishedAt: 3 };
        turns.set(id, cancelled);
        return cancelled;
      }),
      failActive: vi.fn((): Turn[] => []),
    },
    messages: {
      get: vi.fn((id: string) => (id === INSTRUCTOR_MESSAGE.id ? INSTRUCTOR_MESSAGE : undefined)),
      create: vi.fn((input: CreateMessageInput): Message => {
        replies.push(input);
        return { ...input, seq: 2, createdAt: 3 };
      }),
    },
    events: {
      append: vi.fn((input: AppendEventInput): Event => {
        appended.push(input);
        return { seq: appended.length, projectId: input.projectId, turnId: input.turnId ?? null, kind: input.kind, payload: input.payload, ts: 4 };
      }),
    },
    sessions: {
      acquire: vi.fn(async () => session),
      release: vi.fn(),
      close: vi.fn(async () => {}),
    },
    files: {
      findInProject: vi.fn((_projectId: string, _ids: string[]): File[] => []),
    },
    workspaces: {
      hashOutput: vi.fn(async () => hashes.shift() ?? 'after'),
      pathFor: vi.fn((projectId: string) => `/data/projects/${projectId}/workspace`),
    },
    builds: {
      latest: vi.fn((): ApiBuild | undefined => undefined),
      canBuild: vi.fn(async () => true),
      create: vi.fn(async (projectId: string, details?: BuildDetails) => ({ projectId, turnId: details?.turnId, status: 'ready' }) as ApiBuild),
    },
    suggestions: options.suggestions ?? createSuggestionStore(),
    projects: {
      getById: vi.fn((id: string) => (id === 'project-1' ? { id, ownerId: 'user-1' } as Project : undefined)),
    },
    settings: {
      get: vi.fn((_userId: string) => SETTINGS),
    },
    turnLimits: TURN_LIMITS,
    maxTurnMinutes: 60,
  } satisfies RunnerDeps;

  const kinds = () => appended.map((event) => event.kind);
  const payloadsOf = (kind: string) => appended.filter((event) => event.kind === kind).map((event) => event.payload);
  return { deps, runner: createRunner(deps), appended, replies, finished, kinds, payloadsOf };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('runner', () => {
  it('streams progress, stores the reply, builds changed output, and completes the turn', async () => {
    const { session } = scriptedSession(
      [
        { kind: 'text_delta', text: 'Reading the guide. ' },
        { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: 'Writing index.html', category: 'writing' as const },
        { kind: 'tool_end', callId: 'call-1', ok: true },
        { kind: 'notice', text: 'The agent was denied permission to use WebFetch.' },
      ],
      COMPLETED,
    );
    const { deps, runner, replies, finished, kinds, payloadsOf } = setup({ session });

    await runner.executeTurn('turn-1');

    expect(kinds()).toEqual([
      'turn.started',
      'message.delta',
      'tool.started',
      'tool.finished',
      'turn.status',
      'message.completed',
      'turn.status',
      'turn.completed',
    ]);
    expect(session.send).toHaveBeenCalledWith(
      { text: 'Build a self-check on mitosis', attachments: [] },
      SETTINGS,
      TURN_LIMITS,
      expect.any(AbortSignal),
    );
    expect(deps.settings.get).toHaveBeenCalledWith('user-1');

    const replyId = replies[0]!.id;
    expect(payloadsOf('turn.started')).toEqual([{ turnId: 'turn-1', startedAt: 2 }]);
    expect(payloadsOf('message.delta')).toEqual([{ turnId: 'turn-1', messageId: replyId, text: 'Reading the guide. ' }]);
    expect(payloadsOf('tool.started')).toEqual([{ turnId: 'turn-1', callId: 'call-1', name: 'Write', summary: 'Writing index.html', category: 'writing' }]);
    expect(payloadsOf('tool.finished')).toEqual([{ turnId: 'turn-1', callId: 'call-1', ok: true, summary: 'Writing index.html', category: 'writing' }]);
    expect(payloadsOf('turn.status')).toEqual([
      { turnId: 'turn-1', text: 'The agent was denied permission to use WebFetch.', category: 'other' },
      { turnId: 'turn-1', text: 'Checking your build', category: 'checking' },
    ]);
    expect(replies[0]).toMatchObject({ role: 'agent', content: [{ type: 'text', text: COMPLETED.text }], turnId: 'turn-1' });

    expect(deps.builds.create).toHaveBeenCalledWith('project-1', { turnId: 'turn-1', suggestions: [] });
    expect(finished).toEqual([{ id: 'turn-1', input: { status: 'completed', usage: COMPLETED.usage, replyId } }]);
    expect(payloadsOf('turn.completed')).toEqual([{ turnId: 'turn-1', usage: COMPLETED.usage }]);
    expect(deps.sessions.release).toHaveBeenCalledOnce();
    expect(deps.sessions.close).not.toHaveBeenCalled();
  });

  it('builds with the suggestions recorded during the turn, dropping any left from before it', async () => {
    const suggestions = createSuggestionStore();
    suggestions.record('project-1', [ENGAGEMENT]);
    const { deps, runner } = setup({ session: suggestingSession(() => suggestions.record('project-1', [CRITERIA]), COMPLETED), suggestions });

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).toHaveBeenCalledWith('project-1', { turnId: 'turn-1', suggestions: [CRITERIA] });
    expect(suggestions.take('project-1')).toEqual([]);
  });

  it('builds with no suggestions when the turn recorded none, even if an earlier turn left some', async () => {
    const suggestions = createSuggestionStore();
    suggestions.record('project-1', [ENGAGEMENT]);
    const { deps, runner } = setup({ suggestions });

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).toHaveBeenCalledWith('project-1', { turnId: 'turn-1', suggestions: [] });
  });

  it.each([
    ['failed', { status: 'failed', sessionId: null, text: '', error: { code: 'agent_error', message: 'stopped' } }],
    ['cancelled', { status: 'cancelled', sessionId: null, text: '' }],
  ] as const)('drops the suggestions recorded in a %s turn', async (_status, result) => {
    const suggestions = createSuggestionStore();
    const { deps, runner } = setup({ session: suggestingSession(() => suggestions.record('project-1', [CRITERIA]), result), suggestions });

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).not.toHaveBeenCalled();
    expect(suggestions.take('project-1')).toEqual([]);
  });

  it('marks a failed tool call in its finished summary', async () => {
    const { session } = scriptedSession(
      [
        { kind: 'tool_start', callId: 'call-1', name: 'PowerShell', summary: 'Run the QA check', category: 'checking' as const },
        { kind: 'tool_end', callId: 'call-1', ok: false },
      ],
      COMPLETED,
    );
    const { runner, payloadsOf } = setup({ session });

    await runner.executeTurn('turn-1');

    expect(payloadsOf('tool.finished')).toEqual([
      { turnId: 'turn-1', callId: 'call-1', ok: false, summary: 'Failed: Run the QA check', category: 'checking' },
    ]);
  });

  it("reports the agent's steps as status lines, never storing one that repeats the latest line", async () => {
    const { session } = scriptedSession(
      [
        { kind: 'status', text: 'Thinking…', category: 'thinking' as const },
        { kind: 'status', text: 'Thinking…', category: 'thinking' as const },
        { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: 'Writing index.html', category: 'writing' as const },
        { kind: 'status', text: 'Writing index.html', category: 'other' as const },
        { kind: 'tool_end', callId: 'call-1', ok: true },
        { kind: 'status', text: 'Thinking…', category: 'thinking' as const },
        { kind: 'text_delta', text: 'I will make another change.' },
        { kind: 'status', text: 'Thinking…', category: 'thinking' as const },
        { kind: 'notice', text: 'The agent was denied permission to use WebFetch.' },
        { kind: 'notice', text: 'The agent was denied permission to use WebFetch.' },
      ],
      COMPLETED,
    );
    const { runner, appended } = setup({ session });

    await runner.executeTurn('turn-1');

    const feed = appended.flatMap(({ kind, payload }) => {
      const { text, summary } = payload as { text?: string; summary?: string };
      return kind === 'turn.status' || kind.startsWith('tool.') ? [`${kind}: ${text ?? summary}`] : [];
    });
    expect(feed).toEqual([
      'turn.status: Thinking…',
      'tool.started: Writing index.html',
      'tool.finished: Writing index.html',
      'turn.status: Thinking…',
      'turn.status: Thinking…',
      'turn.status: The agent was denied permission to use WebFetch.',
      'turn.status: Checking your build',
    ]);
  });

  it.each([
    ['completed', COMPLETED, 'turn.completed'],
    ['failed', { status: 'failed', sessionId: null, text: '', error: { code: 'agent_error', message: 'm' } }, 'turn.failed'],
    ['cancelled', { status: 'cancelled', sessionId: null, text: '' }, 'turn.cancelled'],
  ] as const)('fails a tool call that never finishes when a %s turn ends', async (_status, result, endKind) => {
    const { session } = scriptedSession(
      [
        { kind: 'tool_start', callId: 'call-1', name: 'Write', summary: 'Writing index.html', category: 'writing' as const },
        { kind: 'tool_start', callId: 'call-2', name: 'Read', summary: 'Reading SKILL.md', category: 'reading' as const },
        { kind: 'tool_end', callId: 'call-2', ok: true },
      ],
      result,
    );
    const { runner, kinds, payloadsOf } = setup({ session, hashes: ['same', 'same'] });

    await runner.executeTurn('turn-1');

    expect(payloadsOf('tool.started')).toHaveLength(2);
    expect(payloadsOf('tool.finished')).toEqual([
      { turnId: 'turn-1', callId: 'call-2', ok: true, summary: 'Reading SKILL.md', category: 'reading' },
      { turnId: 'turn-1', callId: 'call-1', ok: false, summary: 'Failed: Writing index.html', category: 'writing' },
    ]);
    expect(kinds().at(-1)).toBe(endKind);
  });

  it('creates no build when the output is unchanged since the turn started', async () => {
    const { deps, runner, kinds } = setup({ hashes: ['same', 'same'] });

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).not.toHaveBeenCalled();
    expect(kinds()).toEqual(['turn.started', 'message.completed', 'turn.completed']);
  });

  it('creates no build when the changed output cannot be built', async () => {
    const { deps, runner } = setup({ hashes: ['before', 'after'] });
    deps.builds.canBuild.mockResolvedValue(false);

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).not.toHaveBeenCalled();
  });

  it.each([
    ['builds output an earlier turn left unbuilt', 'latest-build', ['same', 'same'], true],
    ['skips output that matches the latest build', 'after', ['before', 'after'], false],
  ])('once the project has a build, compares with it: %s', async (_case, latestHash, hashes, builds) => {
    const { deps, runner } = setup({ hashes });
    deps.builds.latest.mockReturnValue({ outputHash: latestHash } as ApiBuild);

    await runner.executeTurn('turn-1');

    expect(deps.builds.create).toHaveBeenCalledTimes(builds ? 1 : 0);
  });

  it.each([
    ['tells the agent which version was restored while the output still holds it', 'restored', expect.stringContaining('restored version 2 of the activity, which CDK saved as version 6')],
    ['sends no note once the output has changed', 'edited', undefined],
  ])('after a restore, %s', async (_case, startHash, note) => {
    const { session } = scriptedSession([], COMPLETED);
    const { deps, runner } = setup({ session, hashes: [startHash, startHash] });
    deps.builds.latest.mockReturnValue({ version: 6, restoredFromVersion: 2, outputHash: 'restored' } as ApiBuild);

    await runner.executeTurn('turn-1');

    expect(session.send.mock.calls[0]![0].note).toEqual(note);
  });

  it('completes the turn when its build fails QA', async () => {
    const { deps, runner, finished, kinds } = setup();
    deps.builds.create.mockResolvedValue({ status: 'failed', error: { code: 'qa_failed', message: 'm' } } as ApiBuild);

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input.status).toBe('completed');
    expect(kinds().at(-1)).toBe('turn.completed');
  });

  it('keeps distinct assistant messages around tool calls and links the final reply', async () => {
    const { session } = scriptedSession([
      { kind: 'message_start' },
      { kind: 'text_delta', text: 'I will ' },
      { kind: 'text_delta', text: 'edit the activity.' },
      { kind: 'tool_start', callId: 'edit', name: 'Edit', summary: 'Editing index.html', category: 'writing' as const },
      { kind: 'tool_end', callId: 'edit', ok: true },
      { kind: 'message_start' },
      { kind: 'text_delta', text: 'The activity is ready.' },
    ], { ...COMPLETED, text: 'The activity is ready.' });
    const { runner, replies, payloadsOf, finished } = setup({ session });
    await runner.executeTurn('turn-1');
    expect(replies.map(reply => reply.content)).toEqual([
      [{ type: 'text', text: 'I will edit the activity.' }],
      [{ type: 'text', text: 'The activity is ready.' }],
    ]);
    expect(new Set(replies.map(reply => reply.id)).size).toBe(2);
    expect(payloadsOf('message.delta')).toEqual([
      { turnId: 'turn-1', messageId: replies[0]!.id, text: 'I will ' },
      { turnId: 'turn-1', messageId: replies[0]!.id, text: 'edit the activity.' },
      { turnId: 'turn-1', messageId: replies[1]!.id, text: 'The activity is ready.' },
    ]);
    expect(payloadsOf('message.completed')).toHaveLength(2);
    expect(finished[0]!.input.replyId).toBe(replies[1]!.id);
  });

  it('does not create empty bubbles for tool-only assistant messages', async () => {
    const { session } = scriptedSession([
      { kind: 'message_start' },
      { kind: 'message_start' },
      { kind: 'tool_start', callId: 'read', name: 'Read', summary: 'Reading index.html', category: 'reading' as const },
      { kind: 'tool_end', callId: 'read', ok: true },
      { kind: 'message_start' },
      { kind: 'text_delta', text: 'Ready.' },
    ], { ...COMPLETED, text: '' });
    const { runner, replies } = setup({ session });
    await runner.executeTurn('turn-1');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.content).toEqual([{ type: 'text', text: 'Ready.' }]);
  });

  it('stores the streamed text as the reply when the final message is empty', async () => {
    const { session } = scriptedSession(
      [
        { kind: 'text_delta', text: 'Built it. ' },
        { kind: 'text_delta', text: 'The check passed.' },
      ],
      { ...COMPLETED, text: '' },
    );
    const { runner, replies } = setup({ session });

    await runner.executeTurn('turn-1');

    expect(replies[0]!.content).toEqual([{ type: 'text', text: 'Built it. The check passed.' }]);
  });

  it("fails the turn with a plain message and the driver's code when the agent fails, and closes the session", async () => {
    const { session } = scriptedSession([{ kind: 'text_delta', text: 'Working' }], {
      status: 'failed',
      sessionId: 'session-1',
      text: 'Working',
      error: { code: 'agent_busy', message: 'API Error: 429' },
      usage: { steps: 1 },
    });
    const { deps, runner, finished, kinds, payloadsOf } = setup({ session });

    await runner.executeTurn('turn-1');

    const error = { code: 'agent_busy', message: "The agent's account is busy or has reached its usage limit.", nextStep: 'try_later' };
    expect(finished).toEqual([{ id: 'turn-1', input: { status: 'failed', error, usage: { steps: 1 } } }]);
    expect(kinds()).toEqual(['turn.started', 'message.delta', 'turn.failed']);
    expect(payloadsOf('turn.failed')).toEqual([{ turnId: 'turn-1', error }]);
    expect(deps.messages.create).not.toHaveBeenCalled();
    expect(deps.builds.create).not.toHaveBeenCalled();
    expect(deps.sessions.close).toHaveBeenCalledOnce();
    expect(deps.sessions.release).not.toHaveBeenCalled();
  });

  it('reports a cancelled agent result as a cancelled turn and closes the session', async () => {
    const { session } = scriptedSession([], { status: 'cancelled', sessionId: null, text: '' });
    const { deps, runner, finished, kinds } = setup({ session });

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input.status).toBe('cancelled');
    expect(kinds()).toEqual(['turn.started', 'turn.cancelled']);
    expect(deps.sessions.close).toHaveBeenCalledOnce();
  });

  it('cancels a turn whose session is still opening, so its agent starts already stopped', async () => {
    const { session, signals } = scriptedSession([], { status: 'cancelled', sessionId: null, text: '' });
    const { deps, runner, finished } = setup({ session });
    let openSession!: (value: AgentSession) => void;
    const opening = new Promise<void>((acquiring) => {
      deps.sessions.acquire.mockImplementation(() => {
        acquiring();
        return new Promise((resolve) => (openSession = resolve));
      });
    });

    const ended = runner.executeTurn('turn-1');
    await opening;
    runner.cancel('turn-1');
    openSession(session);
    await ended;

    expect(signals[0]!.aborted).toBe(true);
    expect(finished[0]!.input.status).toBe('cancelled');
  });

  it('fails with workspace_missing before acquiring a session when the workspace is gone', async () => {
    const { deps, runner, finished, kinds, payloadsOf } = setup();
    deps.workspaces.hashOutput.mockRejectedValue(new WorkspaceMissing());

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input).toMatchObject({ status: 'failed', error: { code: 'workspace_missing' } });
    expect(kinds()).toEqual(['turn.started', 'turn.failed']);
    expect(deps.sessions.acquire).not.toHaveBeenCalled();
    expect(payloadsOf('turn.failed')).toEqual([{ turnId: 'turn-1', error: { code: 'workspace_missing', ...TURN_ERRORS.workspace_missing } }]);
  });

  it('keeps workspace_missing, the usage, and the reply when the output disappears after the agent finishes', async () => {
    const { deps, runner, replies, finished } = setup();
    deps.workspaces.hashOutput.mockResolvedValueOnce('before').mockRejectedValueOnce(new WorkspaceMissing());

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input).toMatchObject({
      status: 'failed',
      error: { code: 'workspace_missing' },
      usage: COMPLETED.usage,
      replyId: replies[0]!.id,
    });
  });

  it('fails without handing a session back when none could be acquired', async () => {
    const { deps, runner, finished } = setup();
    deps.sessions.acquire.mockRejectedValue(new Error('The session for project project-1 is busy'));

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input).toMatchObject({ status: 'failed', error: { code: 'internal_error' } });
    expect(deps.sessions.release).not.toHaveBeenCalled();
    expect(deps.sessions.close).not.toHaveBeenCalled();
  });

  it('closes the session when the agent cannot start', async () => {
    const { session } = scriptedSession([], COMPLETED);
    session.send.mockImplementation(() => {
      throw new Error('spawn claude ENOENT');
    });
    const { deps, runner, finished, payloadsOf } = setup({ session });

    await runner.executeTurn('turn-1');

    expect(finished[0]!.input).toMatchObject({ status: 'failed', error: { code: 'internal_error' } });
    expect(deps.sessions.close).toHaveBeenCalledOnce();
    expect(payloadsOf('turn.failed')).toEqual([{ turnId: 'turn-1', error: { code: 'internal_error', ...TURN_ERRORS.internal_error } }]);
  });

  it('aborts the agent and fails once when progress cannot be reported', async () => {
    const { session, signals } = scriptedSession([{ kind: 'text_delta', text: 'Hi' }], new Promise<TurnResult>(() => {}));
    const { deps, runner, appended, kinds } = setup({ session });
    const append = deps.events.append.getMockImplementation()!;
    deps.events.append.mockImplementation((input) => {
      if (input.kind === 'message.delta') throw new Error('disk full');
      return append(input);
    });

    await runner.executeTurn('turn-1');

    expect(signals[0]!.aborted).toBe(true);
    expect(deps.sessions.close).toHaveBeenCalledOnce();
    expect(kinds()).toEqual(['turn.started', 'turn.failed']);
    expect(appended.at(-1)!.payload).toMatchObject({ error: { code: 'internal_error' } });
  });

  it('fails once and keeps the reply when the build step throws', async () => {
    const { deps, runner, replies, finished, kinds, payloadsOf } = setup();
    deps.builds.create.mockRejectedValue(new Error('EPERM'));

    await runner.executeTurn('turn-1');

    expect(kinds()).toEqual(['turn.started', 'message.completed', 'turn.status', 'turn.failed']);
    expect(finished).toEqual([
      {
        id: 'turn-1',
        input: {
          status: 'failed',
          error: { code: 'internal_error', ...TURN_ERRORS.internal_error },
          usage: COMPLETED.usage,
          replyId: replies[0]!.id,
        },
      },
    ]);
    expect(payloadsOf('turn.failed')).toEqual([{ turnId: 'turn-1', error: { code: 'internal_error', ...TURN_ERRORS.internal_error } }]);
  });

  it('does nothing for a turn that is not queued', async () => {
    const { deps, runner, appended } = setup();
    await runner.executeTurn('turn-1');
    appended.length = 0;

    await runner.executeTurn('turn-1');

    expect(appended).toEqual([]);
    expect(deps.sessions.acquire).toHaveBeenCalledOnce();
  });

  it('resolves even when the outcome cannot be stored', async () => {
    const { deps, runner } = setup();
    const logRecords = captureLog();
    deps.turns.finish.mockImplementation(() => {
      throw new Error('database is locked');
    });

    await expect(runner.executeTurn('turn-1')).resolves.toBeUndefined();
    expect(logRecords).toContainEqual(expect.objectContaining({ level: 50, msg: 'Failed to run the turn', turnId: 'turn-1' }));
  });

  it('fails a cancelled turn as time_limit_exceeded when the time limit fires', async () => {
    vi.useFakeTimers();
    const cancelled: TurnResult = { status: 'cancelled', sessionId: null, text: '', usage: { steps: 2 } };
    const { session, signals } = scriptedSession([], cancelled);
    session.send = vi.fn((_input, _settings, _limits, signal: AbortSignal) => {
      signals.push(signal);
      return {
        events: (async function* () {})(),
        result: new Promise<TurnResult>((resolve) => {
          signal.addEventListener('abort', () => resolve(cancelled), { once: true });
        }),
      };
    });
    const { deps, runner } = setup({ session, hashes: ['same', 'same'] });
    deps.maxTurnMinutes = 2;

    const ended = runner.executeTurn('turn-1');
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await ended;

    expect(signals[0]!.aborted).toBe(true);
    expect(deps.turns.finish).toHaveBeenCalledWith(
      'turn-1',
      expect.objectContaining({ status: 'failed', error: expect.objectContaining({ code: 'time_limit_exceeded' }) }),
    );
  });

  it('fails every interrupted turn with code interrupted', () => {
    const { deps, runner, appended } = setup();
    const running = { ...queuedTurn('turn-2'), status: 'running' as const };
    deps.turns.failActive.mockReturnValue([queuedTurn('turn-1'), running]);

    runner.failInterrupted();

    const error = {
      code: 'interrupted',
      message: 'The app closed before this request finished. Changes made so far are kept.',
      nextStep: 'send_again',
    };
    expect(deps.turns.failActive).toHaveBeenCalledWith(error);
    expect(appended).toEqual([
      { projectId: 'project-1', turnId: 'turn-1', kind: 'turn.failed', payload: { turnId: 'turn-1', error } },
      { projectId: 'project-1', turnId: 'turn-2', kind: 'turn.failed', payload: { turnId: 'turn-2', error } },
    ]);
  });
});

describe('attachments', () => {
  const file = (id: string, name: string, mime: File['mime']): File => ({ id, projectId: 'project-1', name, mime, size: 100, createdAt: 1 });

  it("gives the agent the message's files in the order sent, a Word file as its text", async () => {
    const { deps, runner } = setup();
    deps.messages.get.mockReturnValue({
      ...INSTRUCTOR_MESSAGE,
      content: [
        { type: 'text', text: 'Use these' },
        { type: 'file', fileId: 'file-word' },
        { type: 'text', text: 'please' },
        { type: 'file', fileId: 'file-pdf' },
        { type: 'file', fileId: 'file-image' },
      ],
    });
    deps.files.findInProject.mockReturnValue([
      file('file-pdf', 'field trip.pdf', 'application/pdf'),
      file('file-image', 'diagram.png', 'image/png'),
      file('file-word', 'lab rules.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ]);

    await runner.executeTurn('turn-1');

    const filesDir = join('/data/projects/project-1/workspace', 'files');
    expect(deps.files.findInProject).toHaveBeenCalledWith('project-1', ['file-word', 'file-pdf', 'file-image']);
    const session = await deps.sessions.acquire.mock.results[0]!.value;
    expect(session.send).toHaveBeenCalledWith(
      {
        text: 'Use these\nplease',
        attachments: [
          { path: join(filesDir, 'file-word.txt'), name: 'lab rules.docx', mime: 'text/plain' },
          { path: join(filesDir, 'file-pdf.pdf'), name: 'field trip.pdf', mime: 'application/pdf' },
          { path: join(filesDir, 'file-image.png'), name: 'diagram.png', mime: 'image/png' },
        ],
      },
      SETTINGS,
      TURN_LIMITS,
      expect.any(AbortSignal),
    );
  });
});
