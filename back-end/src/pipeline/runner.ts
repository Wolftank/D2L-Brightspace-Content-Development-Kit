import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AgentSettings, BuildSuggestion, EventKind, EventPayloads, ProgressCategory, TurnError } from '@cdk/contract';
import type { AgentEvent, AgentSession, TurnErrorCode, TurnInput, TurnLimits, TurnResult } from '../agent/AgentDriver.js';
import { restoredVersionNote } from '../agent/instructions.js';
import type { FilesRepo } from '../db/files.js';
import type { MessagesRepo } from '../db/messages.js';
import type { ProjectsRepo } from '../db/projects.js';
import type { Turn } from '../db/schema.js';
import type { FinishedTurnDetails, FinishTurnInput, RunningTurn, TurnsRepo } from '../db/turns.js';
import { WorkspaceMissing } from '../errors.js';
import { log } from '../log.js';
import type { BuildService } from '../services/builds.js';
import type { SettingsService } from '../services/settings.js';
import { attachmentFor } from '../services/files.js';
import type { WorkspaceService } from '../services/workspaces.js';
import type { EventService } from './events.js';
import type { SessionService } from './sessions.js';
import type { SuggestionStore } from './suggestions.js';

export type RunnerErrorCode = TurnErrorCode | 'workspace_missing' | 'interrupted' | 'time_limit_exceeded' | 'internal_error';

/** What the instructor reads when a turn fails, and the one thing to do next, by error code. */
export const TURN_ERRORS: Record<RunnerErrorCode, Omit<TurnError, 'code'>> = {
  agent_error: { message: 'The agent stopped with an error before it finished.', nextStep: 'send_again' },
  agent_signed_out: { message: "The agent isn't signed in, or its account can't be used.", nextStep: 'sign_in' },
  agent_billing: { message: "The agent's account has a billing or account problem.", nextStep: 'try_later' },
  agent_busy: { message: "The agent's account is busy or has reached its usage limit.", nextStep: 'try_later' },
  agent_unrestricted: { message: "The agent started with tools or skills CDK doesn't allow, so the request didn't run.", nextStep: 'try_later' },
  max_steps_exceeded: { message: 'The request needed more steps than allowed.', nextStep: 'smaller_request' },
  max_budget_exceeded: { message: 'The request reached its spending limit.', nextStep: 'smaller_request' },
  no_result: { message: 'The agent stopped unexpectedly before it finished.', nextStep: 'send_again' },
  driver_error: { message: 'The agent stopped unexpectedly before it finished.', nextStep: 'send_again' },
  workspace_missing: { message: "This project's files are missing, so the request couldn't run.", nextStep: 'new_project' },
  interrupted: { message: 'The app closed before this request finished. Changes made so far are kept.', nextStep: 'send_again' },
  time_limit_exceeded: { message: 'The request ran longer than allowed. Changes made so far are kept.', nextStep: 'smaller_request' },
  internal_error: { message: 'Something went wrong while running this request.', nextStep: 'send_again' },
};

export interface RunnerDeps {
  turns: Pick<TurnsRepo, 'start' | 'cancelQueued' | 'finish' | 'failActive'>;
  messages: Pick<MessagesRepo, 'get' | 'create'>;
  events: Pick<EventService, 'append'>;
  sessions: Pick<SessionService, 'acquire' | 'release' | 'close'>;
  files: Pick<FilesRepo, 'findInProject'>;
  workspaces: Pick<WorkspaceService, 'hashOutput' | 'pathFor'>;
  builds: Pick<BuildService, 'create' | 'latest' | 'canBuild'>;
  /** Where the agent's `record_suggestions` calls leave the suggestions for the request's build. */
  suggestions: Pick<SuggestionStore, 'take'>;
  projects: Pick<ProjectsRepo, 'getById'>;
  /** The project owner's model and effort, read when each turn starts. */
  settings: Pick<SettingsService, 'get'>;
  /** The caps on every turn. */
  turnLimits: TurnLimits;
  /** The most wall-clock minutes one request may take. */
  maxTurnMinutes: number;
}

/** Runs instructor requests through the agent, one turn at a time per project. */
export interface Runner {
  /**
   * Runs a `queued` turn to one final status and one final event, and does
   * nothing for any other turn. Never rejects: failures are stored on the
   * turn and reported through the event stream.
   */
  executeTurn(turnId: string): Promise<void>;
  /** Cancels a `queued` or `running` turn, and does nothing for any other. */
  cancel(turnId: string): void;
  /** Cancels every running turn and resolves once each has ended. */
  cancelAll(): Promise<void>;
  /** Fails every `queued` or `running` turn with code `interrupted`. Call once at startup, after the back end holds its port and before it handles a request. */
  failInterrupted(): void;
}

/** The code for an error thrown while running a turn. */
function thrownCode(err: unknown): RunnerErrorCode {
  return err instanceof WorkspaceMissing ? 'workspace_missing' : 'internal_error';
}

interface StatusFeed {
  replyStarted(): void;
  status(text: string, category: ProgressCategory): void;
  toolStarted(callId: string, name: string, summary: string, category: Exclude<ProgressCategory, 'thinking'>): void;
  toolFinished(callId: string, ok: boolean): void;
  /** Finishes every started call that has no `tool.finished` with `ok: false`. */
  failUnfinished(): void;
}

interface StreamedReply {
  id: string;
  text: string;
}

interface Conversation {
  result: TurnResult;
  replies: StreamedReply[];
}

const TIME_LIMIT = 'time_limit';

export function createRunner(deps: RunnerDeps): Runner {
  function append<K extends EventKind>(turn: Turn, kind: K, payload: EventPayloads[K]): void {
    deps.events.append({ projectId: turn.projectId, turnId: turn.id, kind, payload });
  }

  function turnLog(turn: Turn) {
    return log.child({ projectId: turn.projectId, turnId: turn.id });
  }

  function failure(turn: Turn, code: RunnerErrorCode, detail: unknown, rest: FinishedTurnDetails = {}): FinishTurnInput {
    turnLog(turn).error({ code, err: detail }, 'Turn failed');
    return { ...rest, status: 'failed', error: { code, ...TURN_ERRORS[code] } };
  }

  function instructorInput(turn: Turn): TurnInput {
    const message = deps.messages.get(turn.messageId);
    if (!message) throw new Error(`Turn ${turn.id} has no instructor message ${turn.messageId}`);
    const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
    const fileIds = message.content.flatMap((block) => (block.type === 'file' ? [block.fileId] : []));
    const files = new Map(deps.files.findInProject(turn.projectId, fileIds).map((file) => [file.id, file]));
    const filesDir = join(deps.workspaces.pathFor(turn.projectId), 'files');
    const attachments = fileIds.flatMap((id) => {
      const file = files.get(id);
      return file ? [attachmentFor(file, filesDir)] : [];
    });
    return { text, attachments };
  }

  /** CDK's note for a turn that starts while `out/`, whose hash is `outputHash`, still holds the version the instructor restored. */
  function restoreNote(turn: Turn, outputHash: string): string | undefined {
    const latest = deps.builds.latest(turn.projectId);
    if (!latest || latest.restoredFromVersion === null || latest.outputHash !== outputHash) return undefined;
    return restoredVersionNote({ version: latest.version, restoredFromVersion: latest.restoredFromVersion });
  }

  /**
   * The turn's status feed: its `turn.status`, `tool.started` and
   * `tool.finished` lines. A `turn.status` repeating the latest line is not
   * stored.
   */
  function statusFeed(turn: Turn): StatusFeed {
    const unfinishedCalls = new Map<string, { summary: string; category: Exclude<ProgressCategory, 'thinking'> }>();
    let latestLine: string | undefined;

    function line<K extends 'turn.status' | 'tool.started' | 'tool.finished'>(kind: K, payload: EventPayloads[K], text: string): void {
      append(turn, kind, payload);
      latestLine = text;
    }

    function toolFinished(callId: string, ok: boolean): void {
      const { summary, category } = unfinishedCalls.get(callId) ?? { summary: 'Using a tool', category: 'other' as const };
      unfinishedCalls.delete(callId);
      const text = ok ? summary : `Failed: ${summary}`;
      line('tool.finished', { turnId: turn.id, callId, ok, summary: text, category }, text);
    }

    return {
      replyStarted() { latestLine = undefined; },
      status(text, category) {
        if (text !== latestLine) line('turn.status', { turnId: turn.id, text, category }, text);
      },
      toolStarted(callId, name, summary, category) {
        unfinishedCalls.set(callId, { summary, category });
        line('tool.started', { turnId: turn.id, callId, name, summary, category }, summary);
      },
      toolFinished,
      failUnfinished() {
        for (const callId of [...unfinishedCalls.keys()]) toolFinished(callId, false);
      },
    };
  }

  function progress(turn: Turn, replyId: string, event: AgentEvent, feed: StatusFeed): void {
    switch (event.kind) {
      case 'message_start':
        return;
      case 'text_delta':
        feed.replyStarted();
        append(turn, 'message.delta', { turnId: turn.id, messageId: replyId, text: event.text });
        return;
      case 'tool_start':
        feed.toolStarted(event.callId, event.name, event.summary, event.category);
        return;
      case 'tool_end':
        feed.toolFinished(event.callId, event.ok);
        return;
      case 'status':
        feed.status(event.text, event.category);
        return;
      case 'notice':
        feed.status(event.text, 'other');
        return;
    }
  }

  /** The model and effort of the project's owner, which the turn runs on to its end. */
  function ownerSettings(turn: Turn): AgentSettings {
    const project = deps.projects.getById(turn.projectId);
    if (!project) throw new Error(`Turn ${turn.id} has no project ${turn.projectId}`);
    return deps.settings.get(project.ownerId);
  }

  /** Sends the request and reports the agent's progress, failing any tool call left unfinished when the agent's events end. On a thrown error the turn's agent work is aborted. */
  async function converse(
    turn: Turn,
    session: AgentSession,
    input: TurnInput,
    settings: AgentSettings,
    replyId: string,
    feed: StatusFeed,
    controller: AbortController,
  ): Promise<Conversation> {
    const replies: StreamedReply[] = [{ id: replyId, text: '' }];
    try {
      const agentTurn = session.send(input, settings, deps.turnLimits, controller.signal);
      for await (const event of agentTurn.events) {
        if (event.kind === 'message_start' && replies.at(-1)!.text !== '') {
          replies.push({ id: randomUUID(), text: '' });
        }
        const current = replies.at(-1)!;
        if (event.kind === 'text_delta') current.text += event.text;
        progress(turn, current.id, event, feed);
      }
      feed.failUnfinished();
      return { result: await agentTurn.result, replies };
    } catch (err) {
      controller.abort();
      throw err;
    }
  }

  /** Acquires the project's session for the conversation, then releases it after a completed result and closes it otherwise. */
  async function converseInSession(
    turn: Turn,
    input: TurnInput,
    settings: AgentSettings,
    replyId: string,
    feed: StatusFeed,
    controller: AbortController,
  ): Promise<Conversation> {
    const session = await deps.sessions.acquire(turn.projectId);
    let conversation: Conversation | undefined;
    try {
      conversation = await converse(turn, session, input, settings, replyId, feed, controller);
      return conversation;
    } finally {
      if (conversation?.result.status === 'completed') {
        deps.sessions.release(turn.projectId);
      } else {
        await deps.sessions.close(turn.projectId).catch((err: unknown) => {
          log.error({ projectId: turn.projectId, err }, 'Failed to close the session');
        });
      }
    }
  }

  /**
   * Builds the output, with `suggestions`, when it can be built and differs
   * from the latest build's, or from `startHash` before the project's first build.
   */
  async function buildIfChanged(turn: Turn, startHash: string, feed: StatusFeed, suggestions: BuildSuggestion[]): Promise<void> {
    const outputHash = await deps.workspaces.hashOutput(turn.projectId);
    const latest = deps.builds.latest(turn.projectId);
    if (outputHash === (latest ? latest.outputHash : startHash)) return;
    if (!(await deps.builds.canBuild(turn.projectId))) return;
    feed.status('Checking your build', 'checking');
    await deps.builds.create(turn.projectId, { turnId: turn.id, suggestions });
  }

  async function run(turn: RunningTurn, controller: AbortController): Promise<FinishTurnInput> {
    append(turn, 'turn.started', { turnId: turn.id, startedAt: turn.startedAt });
    const settings = ownerSettings(turn);
    turnLog(turn).info({ settings }, 'Turn started');
    const startHash = await deps.workspaces.hashOutput(turn.projectId);
    const input: TurnInput = { ...instructorInput(turn), note: restoreNote(turn, startHash) };
    turnLog(turn).debug({ messageId: turn.messageId, text: input.text }, 'Instructor message');
    let replyId: string = randomUUID();
    const feed = statusFeed(turn);
    deps.suggestions.take(turn.projectId);

    const timer = setTimeout(() => controller.abort(TIME_LIMIT), deps.maxTurnMinutes * 60_000);

    let conversation: Conversation;
    try {
      conversation = await converseInSession(turn, input, settings, replyId, feed, controller);
    } finally {
      clearTimeout(timer);
    }
    const { result, replies } = conversation;
    const suggestions = deps.suggestions.take(turn.projectId);

    if (result.status === 'cancelled') {
      if (controller.signal.reason !== TIME_LIMIT) return { status: 'cancelled', usage: result.usage };
      const minutes = ((Date.now() - turn.startedAt) / 60_000).toFixed(1);
      return failure(turn, 'time_limit_exceeded', `Stopped after ${minutes} minutes, at the ${deps.maxTurnMinutes}-minute time limit`, { usage: result.usage });
    }
    if (result.status === 'failed') {
      const error = result.error ?? { code: 'agent_error', message: 'The driver reported no error' };
      return failure(turn, error.code, error.message, { usage: result.usage });
    }

    const finalReply = replies.at(-1)!;
    if (result.text.trim() !== '') finalReply.text = result.text;
    const savedReplies = replies.filter(reply => reply.text.trim() !== '');
    if (savedReplies.length === 0) savedReplies.push(finalReply);
    for (const streamedReply of savedReplies) {
      replyId = streamedReply.id;
      const reply = deps.messages.create({
        id: replyId,
        projectId: turn.projectId,
        role: 'agent',
        content: [{ type: 'text', text: streamedReply.text }],
        turnId: turn.id,
      });
      turnLog(turn).debug({ messageId: replyId, text: streamedReply.text }, 'Agent reply');
      try {
        append(turn, 'message.completed', { message: reply });
      } catch (err) {
        return failure(turn, thrownCode(err), err, { usage: result.usage, replyId });
      }
    }
    try {
      await buildIfChanged(turn, startHash, feed, suggestions);
    } catch (err) {
      return failure(turn, thrownCode(err), err, { usage: result.usage, replyId });
    }
    return { status: 'completed', usage: result.usage, replyId };
  }

  function finish(turn: Turn, outcome: FinishTurnInput): void {
    deps.turns.finish(turn.id, outcome);
    switch (outcome.status) {
      case 'completed':
        turnLog(turn).info({ usage: outcome.usage }, 'Turn completed');
        append(turn, 'turn.completed', { turnId: turn.id, usage: outcome.usage });
        return;
      case 'failed':
        append(turn, 'turn.failed', { turnId: turn.id, error: outcome.error });
        return;
      case 'cancelled':
        turnLog(turn).info({ usage: outcome.usage }, 'Turn cancelled');
        append(turn, 'turn.cancelled', { turnId: turn.id });
        return;
    }
  }

  async function runToEnd(turn: RunningTurn, controller: AbortController): Promise<void> {
    let outcome: FinishTurnInput;
    try {
      outcome = await run(turn, controller);
    } catch (err) {
      outcome = failure(turn, thrownCode(err), err);
    }
    finish(turn, outcome);
  }

  const running = new Map<string, { controller: AbortController; ended: Promise<void> }>();

  return {
    async executeTurn(turnId) {
      try {
        const turn = deps.turns.start(turnId);
        if (!turn) return;
        const controller = new AbortController();
        const ended = runToEnd(turn, controller);
        running.set(turnId, { controller, ended });
        try {
          await ended;
        } finally {
          running.delete(turnId);
        }
      } catch (err) {
        log.error({ turnId, err }, 'Failed to run the turn');
      }
    },

    cancel(turnId) {
      const turn = running.get(turnId);
      if (turn) {
        turn.controller.abort();
        return;
      }
      const cancelled = deps.turns.cancelQueued(turnId);
      if (!cancelled) return;
      turnLog(cancelled).info('Turn cancelled');
      append(cancelled, 'turn.cancelled', { turnId });
    },

    async cancelAll() {
      const turns = [...running.values()];
      for (const { controller } of turns) controller.abort();
      await Promise.allSettled(turns.map(({ ended }) => ended));
    },

    failInterrupted() {
      const error = { code: 'interrupted', ...TURN_ERRORS.interrupted };
      for (const turn of deps.turns.failActive(error)) {
        turnLog(turn).warn({ code: error.code }, 'Turn failed: the back end stopped while it was running');
        append(turn, 'turn.failed', { turnId: turn.id, error });
      }
    },
  };
}
