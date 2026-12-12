/** Serves the development API, scripted turns, and emulator previews. */
import { NEXT_STEPS } from '../src/api/failure';
import { randomUUID } from 'node:crypto';
import { previewZip, startPreviewServer } from './preview';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { cleanFileName, detectFileType, MAX_FILE_BYTES } from '../../back-end/src/services/file-format.js';
import type {
  FileListResponse,
  ProjectFile,
  UploadFileResponse,
  ApiErrorBody,
  AgentSettings,
  ModelOption,
  SettingsResponse,
  UpdateSettingsRequest,
  UpdateSettingsResponse,
  Build,
  BuildResponse,
  ChatMessage,
  BuildSummary,
  ContentBlock,
  CreateProjectRequest,
  CreateProjectResponse,
  EventKind,
  EventPayloads,
  MeResponse,
  Message,
  MessageHistoryResponse,
  NextStep,
  Project,
  ProjectListResponse,
  ProjectResponse,
  QaFinding,
  SendMessageRequest,
  SendMessageResponse,
  Turn,
  UpdateProjectRequest,
  UpdateProjectResponse,
  User,
} from '@cdk/contract';

const HOST = '127.0.0.1';
const PORT = Number(process.env.STUB_PORT ?? 3001);
const KEEPALIVE_MS = 15_000;


const user: User = { id: 'stub-user', displayName: 'Stub Instructor', email: null, role: 'instructor' };
const availableModels: ModelOption[] = [
  {
    id: 'sonnet',
    name: 'Claude Sonnet',
    description: 'Balanced performance for everyday tasks.',
    efforts: ['low', 'medium', 'high'],
  },
  {
    id: 'opus',
    name: 'Claude Opus',
    description: 'Advanced reasoning for complex tasks.',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  {
    id: 'haiku',
    name: 'Claude Haiku',
    description: 'Fast responses for simpler tasks.',
    efforts: [],
  },
];

let agentSettings: AgentSettings = {
  model: 'sonnet',
  effort: null,
};

function updateAgentSettings(body: unknown): UpdateSettingsResponse {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError('invalid_request');
  }

  const input = body as UpdateSettingsRequest;
  const modelId = input.model ?? agentSettings.model;
  const model = availableModels.find(option => option.id === modelId);

  if (!model) {
    throw new HttpError('invalid_request');
  }

  let effort =
    input.effort === undefined
      ? agentSettings.effort
      : input.effort;

  if (effort !== null && !model.efforts.includes(effort)) {
    if (input.effort !== undefined) {
      throw new HttpError('invalid_request');
    }

    effort = null;
  }

  agentSettings = {
    model: model.id,
    effort,
  };

  return { settings: agentSettings };
}
type Scenario = 'error-action' | 'signed-out' | 'cancelled' | 'meaningful-progress' | 'ok' | 'qa-fail' | 'turn-fail' | 'long-step' | 'long-feed' | 'multi-message' | 'drop' | 'drop-lost';

interface StoredEvent {
  seq: number;
  kind: EventKind;
  payload: unknown;
}

interface ProjectState {
  project: Project;
  files: ProjectFile[];
  messages: Message[];
  builds: Build[];
  events: StoredEvent[];
  subscribers: Set<(event: StoredEvent) => void>;
  streamDrops: Set<() => void>;
  refuseNextStream: boolean;
  activeTurn: Turn | null;
  turns: Map<string, Turn>;
}

const projects = new Map<string, ProjectState>();
const builds = new Map<string, { state: ProjectState; build: Build }>();

/** The stub's API errors, with the back end's statuses, messages, and next steps. `stream_unavailable` is the stub's own. */
const API_ERRORS = {
  file_not_accepted: { status: 422, message: "This file could not be attached.", nextStep: 'send_again' },
  invalid_request: { status: 400, message: "The request couldn't be read.", nextStep: 'send_again' },
  invalid_json: { status: 400, message: "The request couldn't be read.", nextStep: 'send_again' },
  not_found: { status: 404, message: "This project doesn't exist.", nextStep: 'new_project' },
  build_not_found: { status: 404, message: "This build doesn't exist.", nextStep: 'send_again' },
  turn_not_found: { status: 404, message: "This request doesn't exist.", nextStep: 'send_again' },
  turn_active: { status: 409, message: 'A request is already running for this project.', nextStep: 'wait' },
  build_not_ready: { status: 409, message: "This build isn't ready to download.", nextStep: 'try_later' },
  build_failed: { status: 409, message: "This build failed, so it can't be downloaded.", nextStep: 'ask_for_fix' },
  stream_unavailable: { status: 503, message: 'Live progress is unavailable right now.', nextStep: 'try_later' },
  internal_error: { status: 500, message: 'Something went wrong.', nextStep: 'try_later' },
} satisfies Record<string, { status: number; message: string; nextStep: NextStep }>;

class HttpError extends Error {
  constructor(
    readonly code: keyof typeof API_ERRORS,
    readonly details?: unknown,
  ) {
    super(API_ERRORS[code].message);
  }
}

/** The cookie that marks the stub agent signed out for one browser, so specs running side by side keep their own state. */
const SIGNED_OUT_COOKIE = 'stub_signed_out';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, error: HttpError, requestId?: string): void {
  const { status, message, nextStep } = API_ERRORS[error.code];
  sendJson(res, status, { error: { code: error.code, message, nextStep, details: error.details, requestId } } satisfies ApiErrorBody);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError('invalid_json');
  }
}

function getProject(projectId: string): ProjectState {
  const state = projects.get(projectId);
  if (!state) throw new HttpError('not_found');
  return state;
}

function append<K extends EventKind>(state: ProjectState, kind: K, payload: EventPayloads[K]): void {
  const event: StoredEvent = { seq: state.events.length + 1, kind, payload };
  state.events.push(event);
  for (const subscriber of state.subscribers) subscriber(event);
}

function textOf(content: ContentBlock[]): string {
  return content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

function scenarioFor(text: string): Scenario {
  if ((Object.keys(NEXT_STEPS) as NextStep[]).some(step => text.includes('[' + step + ']'))) return 'error-action';
  if (text.includes('[signed-out]')) return 'signed-out';
  if (text.includes('[cancelled]')) return 'cancelled';
  if (text.includes('[drop-lost]')) return 'drop-lost';
  if (text.includes('[drop]')) return 'drop';
  if (text.includes('[multi-message]')) return 'multi-message';
  if (text.includes('[meaningful-progress]')) return 'meaningful-progress';
  if (text.includes('[long-feed]')) return 'long-feed';
  if (text.includes('[long-step]')) return 'long-step';
  if (text.includes('[turn-fail]')) return 'turn-fail';
  if (text.includes('[qa-fail]')) return 'qa-fail';
  return 'ok';
}

const FAILED_FINDINGS: QaFinding[] = [
  {
    rule: 'scorm/completed-on-load',
    severity: 'error',
    file: 'index.html',
    line: 42,
    message: 'lesson_status is set to "completed" during load; D2L will lock the learner out after one attempt.',
    because: 'Once an activity reports "completed", D2L serves later launches in review mode and rejects every write.',
    explanation: 'Students would only get one chance at a score. The activity marks itself complete as soon as it opens, so D2L ignores anything after the first visit. Ask CDK to fix this.',
  },
  {
    rule: 'scorm/suspend-data-budget',
    severity: 'warn',
    file: 'index.html',
    line: 118,
    message: 'suspend_data can exceed 4000 characters; the tenant discards writes over 4096.',
    because: 'Only SCORM 1.2 is exposed on this tenant, so suspend_data is capped.',
    explanation: "D2L stores only a small amount of saved progress for each student. This activity doesn't check that limit, so a student with a lot of progress could lose some of it. Ask CDK to keep saved progress within the limit.",
  },
];

const REPLY_CHUNKS = [
  'I built a ten-question multiple-choice practice set on cell division. ',
  'Students can retake it, and the best score is written to the gradebook. ',
  'Each question gives feedback after an answer, and progress is saved between sessions. ',
  'The package passed the QA gate, so it is ready to download and upload to your course.',
];

/** The reply to a message containing [markdown]: a heading, bold text, a list, code and a link. */
const MARKDOWN_REPLY_CHUNKS = [
  '## What I built\n\n',
  'A practice quiz on **cell division** with ten questions.\n\n',
  '- Students can retake it.\n- The best score goes to the gradebook.\n\n',
  'The last question accepts `mitosis` or `meiosis`. See the [D2L guide](https://community.d2l.com/brightspace) for grading.',
];

/** Plays one turn's events over about seven seconds. */
function runTurn(state: ProjectState, turn: Turn, scenario: Scenario): void {
  const { project } = state;
  const request = state.messages.find(message => message.turnId === turn.id && message.role === 'instructor');
  const pickedAvenue = project.avenue ?? (request && /student and instructor views|content topic/i.test(textOf(request.content)) ? 'topic' : 'scorm');
  const replyChunks = scenario === 'multi-message'
    ? ['I will update the activity. ', 'Then I will check it with the QA gate.']
    : scenario === 'qa-fail'
    ? ['I built the activity, but the QA gate found an issue. Tell me what you would like to change and I can revise it.']
    : request && textOf(request.content).includes('[markdown]')
    ? MARKDOWN_REPLY_CHUNKS
    : state.builds.length > 0
      ? ['I updated your activity with your requested changes. The new version is ready to preview and download.']
      : pickedAvenue === 'topic'
        ? ['I made this a content topic so students and instructors can have separate views.']
        : REPLY_CHUNKS;
  const replyId = randomUUID();
  const initialReplyId = scenario === 'multi-message' ? randomUUID() : replyId;
  const callId = randomUUID();
  let build: Build | null = null;

  const steps: Array<[number, () => void]> = [
    [
      0,
      () => {
        turn.status = 'running';
        turn.startedAt = Date.now();
        append(state, 'turn.started', { turnId: turn.id, startedAt: turn.startedAt });
      },
    ],
    [400, () => append(state, 'turn.status', { turnId: turn.id, text: 'Reading your request', category: 'reading' as const })],
    [1200, () => append(state, 'turn.status', { turnId: turn.id, text: pickedAvenue === 'topic' ? 'Building from the content topic starter' : 'Building from the SCORM starter', category: 'building' as const })],
    ...replyChunks.map(
      (text, index): [number, () => void] => [
        2000 + index * 400,
        () => append(state, 'message.delta', { turnId: turn.id, messageId: initialReplyId, text }),
      ],
    ),
    [
      4000,
      () => append(state, 'tool.started', { turnId: turn.id, callId, name: 'Bash', summary: 'Running the QA gate', category: 'checking' as const }),
    ],
  ];

  if (scenario === 'drop' || scenario === 'drop-lost') {
    steps.push([1600, () => dropStreams(state, scenario === 'drop-lost')]);
  }

  if (scenario === 'multi-message') {
    steps.push([3600, () => {
      const message: Message = {
        id: initialReplyId, projectId: project.id, seq: state.messages.length + 1,
        role: 'agent', content: [{ type: 'text', text: replyChunks.join('') }], turnId: turn.id, createdAt: Date.now(),
      };
      state.messages.push(message);
      append(state, 'message.completed', { message });
    }]);
    steps.push([4900, () => append(state, 'message.delta', {
      turnId: turn.id, messageId: replyId, text: 'The activity is ready to preview and download.',
    })]);
  }

  if (scenario === 'cancelled') {
    steps.push([4800, () => stopTurn(state, turn)]);
  } else if (scenario === 'turn-fail' || scenario === 'error-action' || scenario === 'signed-out') {
    steps.push([
      4800,
      () => {
        turn.status = 'failed';
        turn.finishedAt = Date.now();
        const requestedStep = (Object.keys(NEXT_STEPS) as NextStep[]).find(step => textOf(state.messages.find(message => message.id === turn.messageId)!.content).includes('[' + step + ']'));
        const failure: { code: string; message: string; nextStep: NextStep } = scenario === 'signed-out'
          ? { code: 'agent_signed_out', message: "The agent isn't signed in, or its account can't be used.", nextStep: 'sign_in' }
          : { code: 'agent_error', message: 'The agent stopped before it finished.', nextStep: requestedStep ?? 'send_again' };
        turn.error = failure;
        state.activeTurn = null;
        append(state, 'turn.failed', { turnId: turn.id, error: turn.error });
      },
    ]);
  } else {
    const passed = scenario !== 'qa-fail';
    steps.push(
      [
        4800,
        () =>
          append(state, 'tool.finished', {
            turnId: turn.id,
            callId,
            ok: passed,
            summary: passed ? 'QA gate passed' : `QA gate reported ${FAILED_FINDINGS.length} findings`,
            category: 'checking' as const,
          }),
      ],
      [
        5200,
        () => {
          if (project.avenue === null) {
            project.avenue = pickedAvenue;
            recordActivity(state);
            append(state, 'project.updated', { project: { ...project } });
          }
          build = {
            id: randomUUID(),
            projectId: project.id,
            version: state.builds.length + 1,
            status: 'checking',
            avenue: pickedAvenue,
            qa: null,
            error: null,
            outputHash: null,
            suggestions: [],
            restoredFromVersion: null,
            turnId: turn.id,
            createdAt: Date.now(),
          };
          state.builds.push(build);
          builds.set(build.id, { state, build });
          append(state, 'build.created', { build: { ...build } });
        },
      ],
      [
        6200,
        () => {
          if (!build) return;
          build.status = passed ? 'ready' : 'failed';
          build.qa = { passed, findings: passed ? [] : FAILED_FINDINGS };
          const request = state.messages.find(message => message.turnId === turn.id && message.role === 'instructor');
          if (request && textOf(request.content).includes('with design suggestions')) {
            build.suggestions = [
              { framework: 'tilt', principle: 'Criteria', suggestion: 'Show an example of a strong response before the activity.', reason: 'Students can compare their work with the criteria before submitting.' },
              { framework: 'udl', principle: 'Action & Expression', suggestion: 'Let students explain their answer in writing or with a labeled diagram.', reason: 'Multiple response formats give students more ways to show what they know.' },
            ];
          }
          build.error = passed ? null : { code: 'qa_failed', message: 'The QA check found problems in this build.', nextStep: 'ask_for_fix' };
          recordActivity(state);
          append(state, 'build.updated', { build: { ...build } });
        },
      ],
      [
        6600,
        () => {
          const content: ContentBlock[] = [{ type: 'text', text: scenario === 'multi-message' ? 'The activity is ready to preview and download.' : replyChunks.join('') }];
          if (build) content.push({ type: 'build_ref', buildId: build.id });
          const message: Message = {
            id: replyId,
            projectId: project.id,
            seq: state.messages.length + 1,
            role: 'agent',
            content,
            turnId: turn.id,
            createdAt: Date.now(),
          };
          state.messages.push(message);
          turn.replyId = message.id;
          append(state, 'message.completed', { message });
        },
      ],
      [
        7000,
        () => {
          turn.status = 'completed';
          turn.finishedAt = Date.now();
          turn.usage = { inputTokens: 4200, outputTokens: 900, costUsd: 0.03, steps: 4 };
          state.activeTurn = null;
          append(state, 'turn.completed', { turnId: turn.id, usage: turn.usage });
        },
      ],
    );
  }

  if (scenario === 'meaningful-progress') {
    steps.push(
      [200, () => append(state, 'turn.status', { turnId: turn.id, text: 'Thinking…', category: 'thinking' })],
      [700, () => append(state, 'tool.started', { turnId: turn.id, callId: 'read', name: 'Read', summary: 'Reading authoring guides', category: 'reading' })],
      [800, () => append(state, 'tool.started', { turnId: turn.id, callId: 'search', name: 'Grep', summary: 'Finding source files', category: 'searching' })],
      [900, () => append(state, 'turn.status', { turnId: turn.id, text: 'Thinking…', category: 'thinking' })],
      [1700, () => append(state, 'tool.started', { turnId: turn.id, callId: 'smoke', name: 'CustomCheck', summary: 'Run smoke test of inline engine', category: 'other' })],
      [1800, () => append(state, 'tool.started', { turnId: turn.id, callId: 'write', name: 'Write', summary: 'Writing index.html', category: 'writing' })],
    );
  }

  for (const [delay, step] of steps) {
    const pause = scenario === 'meaningful-progress' && delay >= 1200 ? 4000
      : scenario === 'long-step' && delay >= 2000 ? 20_000
      : scenario === 'long-feed' && delay >= 4000 ? 8000 : 0;
    setTimeout(() => { if (turn.status === 'queued' || turn.status === 'running') step(); }, delay + pause);
  }
  if (scenario === 'long-feed') {
    for (let index = 0; index < 60; index++) {
      setTimeout(() => { if (turn.status === 'running') append(state, 'turn.status', {
        turnId: turn.id,
        text: `Checking activity ${index + 1}: ${'long-content-file-name-'.repeat(8)}index.html`,
        category: 'checking' as const,
      }); }, 1400 + index * 150);
    }
  }
}

function createProject(body: unknown): CreateProjectResponse {
  const input = body as Partial<CreateProjectRequest>;
  if (typeof input.title !== 'string' || input.title.trim() === '') {
    throw new HttpError('invalid_request');
  }
  const now = Date.now();
  const project: Project = {
    id: randomUUID(),
    ownerId: user.id,
    title: input.title.trim(),
    avenue: input.avenue ?? null,
    sessionId: null,
    createdAt: now,
    updatedAt: now,
  };
  projects.set(project.id, {
    project,
    messages: [],
    files: [],
    builds: [],
    events: [],
    subscribers: new Set(),
    streamDrops: new Set(),
    refuseNextStream: false,
    activeTurn: null,
    turns: new Map(),
  });
  return { project };
}

/** Deletes the project with its builds and ends its event streams, refusing while a turn is active, as the back end does. */
function deleteProject(state: ProjectState): void {
  if (state.activeTurn) throw new HttpError('turn_active', { turnId: state.activeTurn.id });
  for (const build of state.builds) builds.delete(build.id);
  for (const drop of [...state.streamDrops]) drop();
  projects.delete(state.project.id);
}

/** Changes the avenue first, as the back end does, so a refused avenue change renames nothing. */
function updateProject(state: ProjectState, body: unknown): UpdateProjectResponse {
  const { title, avenue } = (body ?? {}) as Partial<UpdateProjectRequest>;
  if (title === undefined && avenue === undefined) throw new HttpError('invalid_request');
  if (title !== undefined && (typeof title !== 'string' || !title.trim())) throw new HttpError('invalid_request');
  if (avenue !== undefined && avenue !== 'scorm' && avenue !== 'topic') throw new HttpError('invalid_request');
  if (avenue !== undefined) {
    if (state.activeTurn) throw new HttpError('turn_active', { turnId: state.activeTurn.id });
    if (state.project.avenue !== avenue) {
      state.project = { ...state.project, avenue, updatedAt: Date.now() };
      append(state, 'project.updated', { project: state.project });
    }
  }
  if (title !== undefined) {
    state.project = { ...state.project, title: title.trim(), updatedAt: Date.now() };
    append(state, 'project.updated', { project: state.project });
  }
  return { project: state.project };
}

function summary({ id, version, status, createdAt }: Build): BuildSummary {
  return { id, version, status, createdAt };
}

/** Records that the project was used now, as the back end does when a message is sent or a build finishes. */
function recordActivity(state: ProjectState): void {
  state.project = { ...state.project, updatedAt: Date.now() };
}

function listProjects(): ProjectListResponse {
  const states = [...projects.values()].sort((a, b) => b.project.updatedAt - a.project.updatedAt);
  return { items: states.map((state) => ({ project: state.project, latestBuild: state.builds.length ? summary(state.builds.at(-1)!) : null })) };
}

function projectView(state: ProjectState): ProjectResponse {
  return {
    project: state.project,
    builds: state.builds.map(summary),
    ...(state.activeTurn ? { activeTurn: state.activeTurn } : {}),
  };
}

async function uploadFile(state: ProjectState, req: IncomingMessage): Promise<UploadFileResponse> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_FILE_BYTES + 16 * 1024) {
      req.resume();
      throw new HttpError('file_not_accepted', { reason: 'too_large' });
    }
    chunks.push(bytes);
  }
  const form = await new Response(Buffer.concat(chunks), {
    headers: { 'content-type': req.headers['content-type'] ?? '' },
  }).formData().catch(() => null);
  const entry = form?.get('file');
  let fields = 0;
  form?.forEach(() => { fields++; });
  if (fields !== 1 || !entry || typeof entry === 'string') throw new HttpError('invalid_request');
  if (!entry.size) throw new HttpError('file_not_accepted', { reason: 'empty' });
  if (entry.size > MAX_FILE_BYTES) throw new HttpError('file_not_accepted', { reason: 'too_large' });
  const mime = await detectFileType(new Uint8Array(await entry.arrayBuffer())).catch(() => undefined);
  if (!mime) throw new HttpError('file_not_accepted', { reason: 'type' });
  const file: ProjectFile = {
    id: randomUUID(), projectId: state.project.id, name: cleanFileName(entry.name), mime, size: entry.size, createdAt: Date.now(),
  };
  state.files.push(file);
  return { file };
}

function sendMessage(state: ProjectState, body: unknown): SendMessageResponse {
  const input = body as Partial<SendMessageRequest>;
  if (!Array.isArray(input.content) || !input.content.some((block) => block?.type === 'text')) {
    throw new HttpError('invalid_request');
  }
  const fileBlocks = input.content.filter(block => block?.type === 'file');
  if (fileBlocks.length > 10 || fileBlocks.some(block => !state.files.some(file => file.id === block.fileId))) {
    throw new HttpError('invalid_request');
  }
  if (state.activeTurn) {
    throw new HttpError('turn_active', { turnId: state.activeTurn.id });
  }
  const message: Message = {
    id: randomUUID(),
    projectId: state.project.id,
    seq: state.messages.length + 1,
    role: 'instructor',
    content: input.content,
    turnId: null,
    createdAt: Date.now(),
  };
  const turn: Turn = {
    id: randomUUID(),
    projectId: state.project.id,
    messageId: message.id,
    replyId: null,
    status: 'queued',
    startedAt: null,
    finishedAt: null,
    error: null,
    usage: null,
  };
  message.turnId = turn.id;
  state.messages.push(message);
  recordActivity(state);
  state.activeTurn = turn;
  state.turns.set(turn.id, turn);
  runTurn(state, turn, scenarioFor(textOf(message.content)));
  return { message, turn };
}

/**
 * Ends the project's open event streams, telling clients to retry in two
 * seconds, as a dropped connection would. With `refuseReconnect`, the next
 * stream request gets a 503, so the browser gives up on the stream.
 */
function dropStreams(state: ProjectState, refuseReconnect: boolean): void {
  state.refuseNextStream = refuseReconnect;
  for (const drop of state.streamDrops) drop();
}

function streamEvents(req: IncomingMessage, res: ServerResponse, state: ProjectState, after: number): void {
  if (state.refuseNextStream) {
    state.refuseNextStream = false;
    throw new HttpError('stream_unavailable');
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  const write = (event: StoredEvent) => {
    res.write(`id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event.payload)}\n\n`);
  };

  res.flushHeaders();
  res.write(': connected\n\n');

  for (const event of state.events) {
    if (event.seq > after) write(event);
  }
  state.subscribers.add(write);
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);

  const detach = () => {
    clearInterval(keepalive);
    state.subscribers.delete(write);
    state.streamDrops.delete(drop);
  };
  const drop = () => {
    detach();
    res.write('retry: 2000\n\n');
    res.end();
  };
  state.streamDrops.add(drop);
  req.on('close', detach);
}

function stopTurn(state: ProjectState, turn: Turn): void {
  if (turn.status !== 'queued' && turn.status !== 'running') return;
  if (state.builds.some(build => build.turnId === turn.id)) return;
  turn.status = 'cancelled';
  turn.finishedAt = Date.now();
  state.activeTurn = null;
  append(state, 'turn.cancelled', { turnId: turn.id });
}

function download(res: ServerResponse, buildId: string): void {
  const entry = builds.get(buildId);
  if (!entry) throw new HttpError('build_not_found');
  if (entry.build.status === 'failed') throw new HttpError('build_failed');
  if (entry.build.status !== 'ready') throw new HttpError('build_not_ready');
  const name = `${entry.state.project.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-v${entry.build.version}.zip`;
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${name}"`,
    'Content-Length': previewZip.length,
  });
  res.end(previewZip);
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${HOST}`);
  const method = req.method ?? 'GET';
  const segments = url.pathname.split('/').filter(Boolean);

  if (segments[0] !== 'api') throw new HttpError('not_found');
  const [, resource, id, sub] = segments;

  if (resource === 'agent' && id === 'sign-in' && method === 'POST') {
    res.writeHead(202, { 'Set-Cookie': SIGNED_OUT_COOKIE + '=; Path=/; Max-Age=0' }).end();
    return;
  }

  if (resource === 'health' && method === 'GET' && !id) return sendJson(res, 200, { ok: true });

  if (resource === 'me' && method === 'GET' && !id) {
    const signedOut = (req.headers.cookie ?? '').includes(SIGNED_OUT_COOKIE + '=1');
    const body: MeResponse = { user, agent: { name: 'stub', ok: !signedOut } };
    return sendJson(res, 200, body);
  }
  if (resource === 'settings' && !id) {
    if (method === 'GET') {
      const signedOut = (req.headers.cookie ?? '')
        .includes(SIGNED_OUT_COOKIE + '=1');

      const body: SettingsResponse = {
        settings: agentSettings,
        models: signedOut ? [] : availableModels,
      };

      return sendJson(res, 200, body);
    }

    if (method === 'PATCH') {
      return sendJson(
        res,
        200,
        updateAgentSettings(await readJson(req)),
      );
    }
  }
  if (resource === 'projects') {
    if (method === 'GET' && !id) return sendJson(res, 200, listProjects());
    if (method === 'POST' && !id) return sendJson(res, 201, createProject(await readJson(req)));
    if (id && !sub && method === 'GET') return sendJson(res, 200, projectView(getProject(id)));
    if (id && !sub && method === 'PATCH') return sendJson(res, 200, updateProject(getProject(id), await readJson(req)));
    if (id && !sub && method === 'DELETE') {
      deleteProject(getProject(id));
      res.writeHead(204).end();
      return;
    }
    if (id && sub === 'files' && method === 'GET') {
      return sendJson(res, 200, { items: getProject(id).files } satisfies FileListResponse);
    }
    if (id && sub === 'files' && method === 'POST') {
      return sendJson(res, 201, await uploadFile(getProject(id), req));
    }
    if (id && sub === 'messages' && method === 'GET') {
      const state = getProject(id);
      const items = state.messages.map((message): ChatMessage => {
        const turn = message.role === 'instructor' && message.turnId ? state.turns.get(message.turnId) : undefined;
        return turn ? { ...message, turn: { id: turn.id, status: turn.status, error: turn.error } } : message;
      });
      return sendJson(res, 200, { items } satisfies MessageHistoryResponse);
    }
    if (id && sub === 'messages' && method === 'POST') {
      const sent = sendMessage(getProject(id), await readJson(req));
      if (textOf(sent.message.content).includes('[signed-out]')) res.setHeader('Set-Cookie', SIGNED_OUT_COOKIE + '=1; Path=/');
      return sendJson(res, 202, sent);
    }
    if (id && sub === 'events' && method === 'GET') {
      const after = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0);
      return streamEvents(req, res, getProject(id), Number.isFinite(after) ? after : 0);
    }
  }

  if (resource === 'turns' && id && sub === 'cancel' && segments.length === 4 && method === 'POST') {
    for (const state of projects.values()) {
      const turn = state.turns.get(id);
      if (!turn) continue;
      stopTurn(state, turn);
      res.writeHead(202).end();
      return;
    }
    throw new HttpError('turn_not_found');
  }

  if (resource === 'builds' && id && sub === 'restore' && method === 'POST') {
    const entry = builds.get(id);
    if (!entry) throw new HttpError('build_not_found');
    const { state, build: source } = entry;
    if (state.activeTurn) throw new HttpError('turn_active');
    if (source.status === 'failed') throw new HttpError('build_failed');
    if (source.status !== 'ready') throw new HttpError('build_not_ready');
    const latest = state.builds.at(-1);
    if ((latest?.id === source.id && latest.avenue === state.project.avenue) || (latest?.restoredFromVersion === source.version && latest.avenue === state.project.avenue)) return sendJson(res, 200, { build: latest });
    const build: Build = { ...structuredClone(source), id: randomUUID(), version: state.builds.length + 1, restoredFromVersion: source.version, turnId: null, createdAt: Date.now() };
    state.builds.push(build); builds.set(build.id, { state, build });
    if (state.project.avenue !== build.avenue) {
      state.project.avenue = build.avenue; recordActivity(state);
      append(state, 'project.updated', { project: { ...state.project } });
    }
    append(state, 'build.created', { build });
    recordActivity(state);
    return sendJson(res, 200, { build });
  }

  if (resource === 'builds' && id && method === 'GET') {
    if (sub === 'download') return download(res, id);
    if (!sub) {
      const entry = builds.get(id);
      if (!entry) throw new HttpError('build_not_found');
      const body: BuildResponse = { build: entry.build };
      return sendJson(res, 200, body);
    }
  }

  throw new HttpError('not_found');
}

/** Optional multi-version project for manually checking version history. */
if (process.env.STUB_VERSION_HISTORY === '1') {
  const { project } = createProject({ title: 'Version history example', avenue: 'scorm' });
  const state = getProject(project.id);
  for (let version = 1; version <= 3; version++) {
    const passed = version !== 2;
    const build: Build = { id: randomUUID(), projectId: project.id, version, avenue: 'scorm', status: passed ? 'ready' : 'failed', qa: { passed, findings: passed ? [] : FAILED_FINDINGS }, error: passed ? null : { code: 'qa_failed', message: 'The QA check found problems in this build.', nextStep: 'ask_for_fix' }, outputHash: 'example-' + version, suggestions: [], restoredFromVersion: null, turnId: null, createdAt: Date.now() };
    state.builds.push(build); builds.set(build.id, { state, build });
    append(state, 'build.created', { build });
  }
}

const server = createServer((req, res) => {
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  route(req, res).catch((error: unknown) => {
    if (error instanceof HttpError) {
      sendError(res, error);
    } else {
      console.error(error);
      sendError(res, new HttpError('internal_error'), requestId);
    }
  });
  res.on('finish', () => console.log(`${req.method} ${req.url} -> ${res.statusCode}`));
});

server.listen(PORT, HOST, () => {
  console.log(`stub back end listening on http://${HOST}:${PORT}`);
  console.log('Scenarios: include [qa-fail], [turn-fail] or [signed-out] in the message text to play a failure.');
});

const previewServer = startPreviewServer((id) => builds.get(id)?.build);
server.on('close', () => previewServer.close());
