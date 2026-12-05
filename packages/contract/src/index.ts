/**
 * The HTTP API and event stream contract from docs/architecture.md: the
 * resources, request and response bodies, and event payloads that the back
 * end sends and the front end reads. Types only; both apps import it with
 * `import type`.
 */

export type Avenue = 'topic' | 'scorm' | 'widget' | 'external';

/** The avenues CDK can build: a project is created with one of these. */
export type BuildableAvenue = Extract<Avenue, 'scorm' | 'topic'>;

/** Who a preview runs as, by the D2L role name a topic reads from `Access.ClasslistRoleName`. */
export type PreviewRole = 'Student' | 'Instructor';

/** The query of `/preview/player.html` on the preview origin. */
export interface PreviewPlayerQuery {
  buildId: string;
  /** A fresh id per launch, echoed in the player's `cdk-preview` messages. */
  attempt: string;
  /** The app's origin; the player answers only to it. */
  parentOrigin: string;
  /** The build's avenue. Defaults to `scorm`. */
  avenue?: BuildableAvenue;
  /** Defaults to `Student`. */
  role?: PreviewRole;
}

export interface User {
  id: string;
  displayName: string;
  email: string | null;
  role: string;
}

export interface Project {
  id: string;
  ownerId: string;
  title: string;
  avenue: Avenue | null;
  targetCourse: string | null;
  sessionId: string | null;
  createdAt: number;
  /** When the project was last used: created, sent a message, or finished a build. Orders the project list. */
  updatedAt: number;
}

/** The type of an accepted file, decided by its content: PDF, Word (.docx), text, PNG, or JPG. */
export type FileMime =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'text/plain'
  | 'image/png'
  | 'image/jpeg';

/** The File resource: a file the instructor uploaded to a project. Named apart from the DOM's `File`. */
export interface ProjectFile {
  id: string;
  projectId: string;
  /** The name the file was uploaded with, cleaned for display. */
  name: string;
  mime: FileMime;
  /** In bytes. */
  size: number;
  createdAt: number;
}

export interface UploadFileResponse {
  file: ProjectFile;
}

export interface FileListResponse {
  /** Oldest first. */
  items: ProjectFile[];
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'file'; fileId: string }
  | { type: 'build_ref'; buildId: string }
  | { type: 'deployment_ref'; deploymentId: string };

export interface Message {
  id: string;
  projectId: string;
  seq: number;
  role: 'instructor' | 'agent';
  content: ContentBlock[];
  turnId: string | null;
  createdAt: number;
}

/** A message as the chat lists it: an instructor message carries a summary of the turn it started. */
export type ChatMessage = Message & { turn?: Pick<Turn, 'id' | 'status' | 'error'> };

/** A page of a project's messages. */
export interface MessageHistoryResponse {
  /** Oldest first. */
  items: ChatMessage[];
  /** Present only when more messages follow; pass it back as `cursor` to read them. */
  nextCursor?: string;
}

export type TurnStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/** The one thing an instructor can do about an error. The front end decides how each is shown. */
export type NextStep = 'send_again' | 'sign_in' | 'try_later' | 'smaller_request' | 'wait' | 'new_project' | 'ask_for_fix';

/** Why a turn failed: `message` says what happened in plain language, and `nextStep` what to do about it. */
export interface TurnError {
  code: string;
  message: string;
  nextStep: NextStep;
}

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  steps?: number;
}

export interface Turn {
  id: string;
  projectId: string;
  messageId: string;
  replyId: string | null;
  status: TurnStatus;
  startedAt: number | null;
  finishedAt: number | null;
  error: TurnError | null;
  usage: TurnUsage | null;
}

export type BuildStatus = 'checking' | 'ready' | 'failed';

export interface QaFinding {
  rule: string;
  severity: 'error' | 'warn';
  file: string;
  line: number | null;
  message: string;
  because?: string;
  /** What the finding means for students and what the instructor can do, in plain language. */
  explanation: string;
}

export interface QaReport {
  passed: boolean;
  findings: QaFinding[];
}

/** Why a build failed: `message` says what happened in plain language, and `nextStep` what to do about it. */
export interface BuildError {
  code: string;
  message: string;
  nextStep: NextStep;
}

/** The TILT elements an assignment states to students. */
export type TiltElement = 'Purpose' | 'Task' | 'Criteria';

/** The UDL principles. */
export type UdlPrinciple = 'Engagement' | 'Representation' | 'Action & Expression';

/** An optional design suggestion on a build, from one TILT element or UDL principle. */
export type BuildSuggestion = { suggestion: string; reason: string } & (
  | { framework: 'tilt'; principle: TiltElement }
  | { framework: 'udl'; principle: UdlPrinciple }
);

export interface Build {
  id: string;
  projectId: string;
  version: number;
  status: BuildStatus;
  avenue: Avenue;
  qa: QaReport | null;
  error: BuildError | null;
  /** Hash of the output the build copied; null while checking and when the copy failed. */
  outputHash: string | null;
  /** The agent's suggestions for this build, most useful first; empty when it made none. */
  suggestions: BuildSuggestion[];
  /** The earlier version this build restored, or null. */
  restoredFromVersion: number | null;
  turnId: string | null;
  createdAt: number;
}

export type BuildSummary = Pick<Build, 'id' | 'version' | 'status' | 'createdAt'>;

export type DeploymentStatus = 'requested' | 'confirmed' | 'deploying' | 'verified' | 'failed';

export interface Deployment {
  id: string;
  buildId: string;
  status: DeploymentStatus;
  targetCourse: string;
  location: string | null;
  verification: unknown | null;
  turnId: string | null;
  confirmedAt: number | null;
  createdAt: number;
}

export type ProgressCategory = 'thinking' | 'reading' | 'searching' | 'writing' | 'checking' | 'building' | 'other';

export interface EventPayloads {
  'project.updated': { project: Project };
  'turn.started': { turnId: string; startedAt: number };
  'turn.status': { turnId: string; text: string; category: ProgressCategory };
  'message.delta': { turnId: string; messageId: string; text: string };
  'message.completed': { message: Message };
  'tool.started': { turnId: string; callId: string; name: string; summary: string; category: Exclude<ProgressCategory, 'thinking'> };
  'tool.finished': { turnId: string; callId: string; ok: boolean; summary: string; category: Exclude<ProgressCategory, 'thinking'>; buildId?: string };
  'build.created': { build: Build };
  'build.updated': { build: Build };
  'deployment.updated': { deployment: Deployment };
  'turn.completed': { turnId: string; usage?: TurnUsage };
  'turn.failed': { turnId: string; error: TurnError };
  'turn.cancelled': { turnId: string };
}

export type EventKind = keyof EventPayloads;

/** One frame of the event stream: `id` is `seq`, `event` is `kind`, `data` is `payload`. */
export type ProjectEvent = {
  [K in EventKind]: { seq: number; kind: K; payload: EventPayloads[K] };
}[EventKind];

/** An API error: `message` says what happened in plain language, and `nextStep` what to do about it. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    nextStep: NextStep;
    details?: unknown;
    /** The response's `X-Request-Id`, on `internal_error` only, to find the request in the server log. */
    requestId?: string;
  };
}

export interface MeResponse {
  user: User;
  mode: 'local' | 'hosted';
  agent: { name: string; ok: boolean; detail?: string };
}

/** How much reasoning effort the agent spends on a request. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** The instructor's model and effort, which each of their requests runs on from the next one. */
export interface AgentSettings {
  /** A model's `id`, or the full model id a model `resolvesTo`. */
  model: string;
  /** Null runs the agent's default effort. */
  effort: Effort | null;
}

/** A model the instructor's agent account can use. */
export interface ModelOption {
  /** What `AgentSettings.model` is set to when the instructor picks this model. */
  id: string;
  /** The full model id that `id` stands for, when `id` is an alias such as `sonnet`. */
  resolvesTo?: string;
  name: string;
  description: string;
  /** The effort levels it supports. Empty when it runs only the agent's default effort. */
  efforts: Effort[];
}

/** The instructor's settings and the models to choose from. `models` is empty when the agent can't list them, such as while signed out. */
export interface SettingsResponse {
  settings: AgentSettings;
  models: ModelOption[];
}

/** Changes the instructor's settings. An omitted field keeps its value. */
export interface UpdateSettingsRequest {
  model?: string;
  effort?: Effort | null;
}

export interface UpdateSettingsResponse {
  settings: AgentSettings;
}

/** Creates a project. An omitted avenue lets CDK pick the format. */
export interface CreateProjectRequest {
  title: string;
  avenue?: BuildableAvenue;
}

export interface CreateProjectResponse {
  project: Project;
}

/** Changes a project's title, its avenue, or both. At least one is required. */
export interface UpdateProjectRequest {
  /** The new title, with the rule for creating a project: trimmed, and not blank. */
  title?: string;
  /** Replaces the project's working output with the avenue's starter. Earlier builds stay. */
  avenue?: BuildableAvenue;
}

export interface UpdateProjectResponse {
  project: Project;
}

export interface ProjectResponse {
  project: Project;
  builds: BuildSummary[];
  latestDeployment?: Deployment;
  activeTurn?: Turn;
}

/** A project in the instructor's project list, with its latest build, or null before its first. */
export interface ProjectListItem {
  project: Project;
  latestBuild: BuildSummary | null;
}

export interface ProjectListResponse {
  /** The caller's projects, most recently used first. */
  items: ProjectListItem[];
}

export interface SendMessageRequest {
  content: ContentBlock[];
}

export interface SendMessageResponse {
  message: Message;
  turn: Turn;
}

export interface BuildResponse {
  build: Build;
  deployments: Deployment[];
}

/** The build a restore made, or the project's latest build when its output already matched the restored version. */
export interface RestoreBuildResponse {
  build: Build;
}
