import { useEffect, useReducer, useRef, useState } from 'react';
import type { ConnectionStatus } from '../WorkingIndicator';
import { readFailure, type Failure } from '../api/failure';
import { getMessages, projectEventsUrl } from '../api/client';
import type {
  Build,
  ProgressCategory,
  ChatMessage,
  Message,
  Project,
  ProjectEvent,
} from '@cdk/contract';

export interface StatusLine {
  seq: number;
  text: string;
  callId?: string;
  category?: Exclude<ProgressCategory, 'thinking'>;
  failed?: boolean;
}

export interface ProjectEventState {
  turn: {
    id: string | null;
    startedAt: number | null;
    currentStep: string;
    status: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled';
  };
  statusLines: StatusLine[];
  streamingMessages: { id: string; turnId: string; text: string }[];
  builds: Build[];
  updatedProject?: Project;
  messages: Message[];
  outcomes: Record<string, { status: string; message?: string; failure?: Failure }>;
}

type ProjectEventReducerAction =
  | ProjectEvent
  | { type: 'build'; build: Build }
  | { type: 'message'; message: Message }
  | { type: 'history'; messages: ChatMessage[] }
  | {
      type: 'restore';
      projectId: string | null;
      state: ProjectEventState;
    };

export const initialProjectEventState: ProjectEventState = {
  turn: {
    id: null,
    startedAt: null,
    currentStep: '',
    status: 'idle',
  },
  statusLines: [],
  streamingMessages: [],
  builds: [],
  messages: [],
  outcomes: {},
};


function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const messages = new Map(current.map(message => [message.id, message]));
  for (const message of incoming) messages.set(message.id, message);
  return [...messages.values()].sort((a, b) => a.seq - b.seq);
}

function updateBuilds(builds: Build[], updatedBuild: Build): Build[] {
  const exists = builds.some((build) => build.id === updatedBuild.id);

  if (!exists) {
    return [...builds, updatedBuild];
  }

  return builds.map((build) =>
    build.id === updatedBuild.id ? updatedBuild : build
  );
}

export function projectEventReducer(
  state: ProjectEventState,
  action: ProjectEventReducerAction,
): ProjectEventState {
  if (!('kind' in action)) {
    if (action.type === 'build') return { ...state, builds: updateBuilds(state.builds, action.build) };
    if (action.type === 'message') return { ...state, messages: mergeMessages(state.messages, [action.message]) };
    if (action.type === 'history') {
      const outcomes = { ...state.outcomes };
      for (const message of action.messages) {
        if (message.turn && !outcomes[message.turn.id]) outcomes[message.turn.id] = {
          status: message.turn.status,
          ...(message.turn.error ? { message: readFailure(message.turn.error).message, failure: readFailure(message.turn.error) } : {}),
        };
      }
      return { ...state, messages: mergeMessages(state.messages, action.messages), streamingMessages: state.streamingMessages.filter(message => !action.messages.some(saved => saved.id === message.id)), outcomes };
    }
    return { ...action.state, messages: mergeMessages(action.state.messages, state.messages.filter(message => message.projectId === action.projectId)) };
  }

  const event = action;

  switch (event.kind) {
    case 'turn.started':
      return {
        ...state,
        turn: {
          id: event.payload.turnId,
          startedAt: event.payload.startedAt,
          currentStep: '',
          status: 'running',
        },
        streamingMessages: [],
        statusLines: [
          { seq: event.seq, text: 'Starting your build' },
        ],
      };

    case 'turn.status':
      if (!event.payload.category) return state;
      if (event.payload.category === 'thinking') return { ...state, turn: { ...state.turn, currentStep: 'Thinking…' } };
      return {
        ...state,
        turn: { ...state.turn, currentStep: event.payload.text },
        statusLines: [
          ...state.statusLines,
          { seq: event.seq, text: event.payload.text, category: event.payload.category },
        ],
      };

    case 'message.delta':
      if (state.messages.some(message => message.id === event.payload.messageId)) return state;
      return {
        ...state,
        turn: { ...state.turn, currentStep: 'Writing your reply' },
        streamingMessages: state.streamingMessages.some(message => message.id === event.payload.messageId)
          ? state.streamingMessages.map(message => message.id === event.payload.messageId ? { ...message, text: message.text + event.payload.text } : message)
          : [...state.streamingMessages, { id: event.payload.messageId, turnId: event.payload.turnId, text: event.payload.text }],
      };

    case 'message.completed':
  return {
    ...state,
    turn: { ...state.turn, currentStep: 'Preparing your result' },
    messages: mergeMessages(state.messages, [event.payload.message]),
    streamingMessages: state.streamingMessages.filter(message => message.id !== event.payload.message.id),
  };

    case 'tool.started':
      return {
        ...state,
        turn: { ...state.turn, currentStep: event.payload.summary },
        statusLines: [
          ...state.statusLines,
          { seq: event.seq, text: event.payload.summary, callId: event.payload.callId, category: event.payload.category },
        ],
      };

    case 'tool.finished':
      return {
        ...state,
        turn: { ...state.turn, currentStep: event.payload.summary },
        statusLines: state.statusLines.map((line) =>
          line.callId === event.payload.callId && !event.payload.ok
            ? { ...line, text: event.payload.summary, failed: true }
            : line,
        ),
      };

    case 'project.updated':
      return { ...state, updatedProject: event.payload.project };
    case 'build.created':
    case 'build.updated':
      return {
        ...state,
        builds: updateBuilds(state.builds, event.payload.build),
      };

    case 'deployment.updated':
      return state;

    case 'turn.completed':
      return {
        ...state,
        outcomes: { ...state.outcomes, [event.payload.turnId]: { status: 'completed' } },
        turn: {
          ...state.turn,
          status: 'completed',
        },
        statusLines: [
          ...state.statusLines,
          { seq: event.seq, text: 'Build complete' },
        ],
      };

    case 'turn.failed':
      return {
        ...state,
        outcomes: { ...state.outcomes, [event.payload.turnId]: { status: 'failed', message: readFailure(event.payload.error).message, failure: readFailure(event.payload.error) } },
        turn: {
          id: event.payload.turnId,
          status: 'failed',
          startedAt: state.turn.startedAt,
          currentStep: state.turn.currentStep,
        },
        statusLines: [
          ...state.statusLines,
          { seq: event.seq, text: readFailure(event.payload.error).message },
        ],
      };

    case 'turn.cancelled':
  return {
    ...state,
    outcomes: { ...state.outcomes, [event.payload.turnId]: { status: 'cancelled' } },
    streamingMessages: state.streamingMessages.filter(message => message.turnId !== event.payload.turnId),
    turn: {
      id: event.payload.turnId,
      status: 'cancelled',
      startedAt: state.turn.startedAt,
      currentStep: state.turn.currentStep,
    },
    statusLines: [
      ...state.statusLines,
      { seq: event.seq, text: 'Request stopped' },
    ],
  };

default:
  return state;
}
}

const turnStatuses: readonly unknown[] = ['idle', 'running', 'completed', 'failed', 'cancelled'] satisfies ProjectEventState['turn']['status'][];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isProjectEventState(value: unknown): value is ProjectEventState {
  if (!isRecord(value) || !isRecord(value.turn)) return false;
  const { turn } = value;
  return (turn.id === null || typeof turn.id === 'string')
    && (turn.startedAt === null || typeof turn.startedAt === 'number')
    && typeof turn.currentStep === 'string'
    && turnStatuses.includes(turn.status)
    && Array.isArray(value.statusLines)
    && Array.isArray(value.streamingMessages)
    && Array.isArray(value.builds)
    && Array.isArray(value.messages)
    && isRecord(value.outcomes);
}

/**
 * Reads a project's saved event state from session storage.
 *
 * Saved state that is unreadable or not a ProjectEventState is discarded
 * along with the saved stream position, so the event stream replays the
 * project from the start.
 */
function readSavedState(projectId: string | null): ProjectEventState {
  if (!projectId) return initialProjectEventState;
  const stateKey = `progress-${projectId}-event-state`;
  const saved = sessionStorage.getItem(stateKey);
  if (saved === null) return initialProjectEventState;
  try {
    const parsed: unknown = JSON.parse(saved);
    if (isProjectEventState(parsed)) return parsed;
  } catch {
    // Unreadable saved state is discarded below.
  }
  sessionStorage.removeItem(stateKey);
  sessionStorage.removeItem(`progress-${projectId}-last-seq`);
  return initialProjectEventState;
}

export function useProjectEvents(projectId: string | null) {
  const [retry, setRetry] = useState(0);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>('reconnecting');
  const storageStateKey = projectId
  ? `progress-${projectId}-event-state`
  : null;

const [state, dispatch] = useReducer(projectEventReducer, projectId, readSavedState);

const previousStorageStateKey = useRef(storageStateKey);
const skipNextPersist = useRef(false);

// Keep this effect above the stream effect. When the project changes,
// readSavedState clears last-seq for discarded state before the stream
// effect reads it to build the ?after= URL.
useEffect(() => {
  if (previousStorageStateKey.current === storageStateKey) {
    return;
  }

  previousStorageStateKey.current = storageStateKey;
  skipNextPersist.current = true;

  dispatch({
    type: 'restore',
    projectId,
    state: readSavedState(projectId),
  });
}, [storageStateKey, projectId]);

useEffect(() => {
  if (!storageStateKey) {
    return;
  }

  if (skipNextPersist.current) {
    skipNextPersist.current = false;
    return;
  }

  sessionStorage.setItem(
    storageStateKey,
    JSON.stringify(state),
  );
}, [state, storageStateKey]);

  useEffect(() => {
    if (!projectId) return;

    const storageKey = `progress-${projectId}-last-seq`;
    const lastSeq = sessionStorage.getItem(storageKey);

    let url = projectEventsUrl(projectId);

    if (lastSeq) {
      url += `?after=${encodeURIComponent(lastSeq)}`;
    }

    setConnection('reconnecting');
    const stream = new EventSource(url);
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    stream.addEventListener('open', () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      setConnection('connected');
    });
    stream.addEventListener('error', () => {
      if (stream.readyState === 2) {
        stream.close();
        clearTimeout(reconnectTimer);
        setConnection('lost');
        return;
      }
      setConnection('reconnecting');
      reconnectTimer ??= setTimeout(() => {
        stream.close();
        setConnection('lost');
      }, 30_000);
    });

    const eventKinds = [
      'turn.started',
      'turn.status',
      'message.delta',
      'message.completed',
      'tool.started',
      'tool.finished',
      'build.created',
      'build.updated',
      'project.updated',
      'deployment.updated',
      'turn.completed',
      'turn.failed',
      'turn.cancelled',
    ] as const;

    for (const kind of eventKinds) {
      stream.addEventListener(kind, (event) => {
        const message = event as MessageEvent<string>;

        const projectEvent = {
  seq: Number(message.lastEventId),
  kind,
  payload: JSON.parse(message.data),
} as ProjectEvent;

const lastProcessedSeq = Number(
  sessionStorage.getItem(storageKey) ?? '0',
);

if (projectEvent.seq <= lastProcessedSeq) {
  return;
}

sessionStorage.setItem(
  storageKey,
  String(projectEvent.seq),
);

dispatch(projectEvent);

      });
    }

    return () => {
      clearTimeout(reconnectTimer);
      stream.close();
    };
  }, [projectId, retry]);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    async function loadHistory() {
      let cursor: string | undefined;
      do {
        const page = await getMessages(projectId!, cursor);
        if (cancelled) return;
        dispatch({ type: 'history', messages: page.items });
        cursor = page.nextCursor;
      } while (cursor);
    }
    void loadHistory().catch(() => { if (!cancelled) setHistoryError('Unable to load the conversation. Reload to try again.'); });
    return () => { cancelled = true; };
  }, [projectId]);

  return { ...state, connection, historyError, addBuild: (build: Build) => dispatch({ type: 'build', build }), reconnect: () => { setHistoryError(null); setRetry(value => value + 1); }, addMessage: (message: Message) => dispatch({ type: 'message', message }) };
}
