import type { AgentSettings, ModelOption, ProgressCategory } from '@cdk/contract';
import type { z, ZodRawShape } from 'zod';

export type AgentName = 'claude' | 'copilot' | 'scripted';

/**
 * Drives one agent on behalf of the session service and the runner.
 *
 * Each driver translates these calls into one agent's SDK, so everything
 * above stays agent-agnostic.
 */
export interface AgentDriver {
  readonly name: AgentName;

  /** The model a request runs on until the instructor chooses one. */
  readonly defaultModel: string;

  /** The models the agent's account can use. Empty when they can't be listed. */
  models(): Promise<ModelOption[]>;

  /** Reports whether the agent is installed and signed in on this host. */
  probe(): Promise<ProbeResult>;

  /** Starts the agent's own sign-in in the instructor's browser, replacing one still waiting. */
  signIn(): void;

  /** Ends a sign-in that is still waiting. */
  endSignIn(): void;

  /** Opens a session in a workspace, reopening `sessionId` when given. */
  open(req: SessionRequest): Promise<AgentSession>;

  /**
   * Deletes every session the agent saved on this computer for `workspaceDir`,
   * for a deleted project, and returns how many it deleted.
   */
  deleteSessions(workspaceDir: string): Promise<number>;
}

export interface ProbeResult {
  ok: boolean;
  /** Human-readable explanation when `ok` is false. */
  detail?: string;
}

/**
 * What a session needs. The agent can use only its file tools, reading inside
 * `workspaceDir` and writing inside its `out/`, `skills`, and `tools`. A session whose agent loads anything
 * else fails its turn with `agent_unrestricted`.
 */
export interface SessionRequest {
  /** The project's workspace. The agent runs inside it. */
  workspaceDir: string;

  /** The agent's session id for this project, when one exists. A driver
   *  that cannot reopen it starts a new session and emits a `notice` event
   *  on the first turn. */
  sessionId: string | null;

  /** Project facts and the kit's rules, delivered to the agent the way it
   *  takes them. */
  instructions: string;

  /** The kit's skills directory. */
  skillsDir: string;

  /** The skills in `skillsDir` the agent may use, by name: those for the
   *  project's output format. The driver delivers only these, the way its
   *  agent takes them. */
  skills: string[];

  /** Tools exposed to the agent, bound to this project and instructor. The
   *  agent may call every one of them; making that true for a given agent's
   *  SDK is the driver's job (see that agent's section in docs/drivers.md). */
  tools: ToolServerSpec;
}

/**
 * An open exchange between the driver and its agent for one project.
 *
 * Whether a process stays alive between turns is the driver's choice; the
 * session service closes idle sessions either way.
 */
export interface AgentSession {
  /** The agent's own identifier for this session, known after the first
   *  turn. Stored on the Project so the session can be reopened after
   *  `close()`. */
  readonly sessionId: string | null;

  /** Runs one turn on the model and effort in `settings`, which may differ from the session's earlier turns. */
  send(input: TurnInput, settings: AgentSettings, limits: TurnLimits, signal: AbortSignal): AgentTurn;

  /** Releases any process the session holds. */
  close(): Promise<void>;
}

export interface TurnInput {
  text: string;
  attachments: Array<{ path: string; name: string; mime: string }>;
  /** What CDK tells the agent ahead of the instructor's text, such as the version the instructor restored. */
  note?: string;
}

/** Caps on one turn. An omitted field imposes no limit. */
export interface TurnLimits {
  /** Maximum model calls in this turn. */
  maxSteps?: number;
  /** Maximum spend for this turn, in US dollars. */
  maxBudgetUsd?: number;
}

/** A named group of tools. The agent sees each one as `mcp__<name>__<tool>`. */
export interface ToolServerSpec {
  name: string;
  // A tool server holds tools with different input types; `any` erases that
  // difference the way an existential type would.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: ToolDef<any>[];
}

export interface ToolDef<Shape extends ZodRawShape> {
  name: string;
  /** What the tool does, for the agent. */
  description: string;
  /** The status line the instructor sees while the agent calls the tool, e.g. "Checking the activity". */
  summary: string;
  /** The fields of the tool's input object. */
  input: Shape;
  handler: (input: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult>;
}

export interface ToolResult {
  /** Text returned to the agent. */
  content: string;
  isError?: boolean;
}

/** A running turn. Consume `events` for progress and await `result` for the outcome. */
export interface AgentTurn {
  /** Progress, in order. Ends when the turn ends. */
  events: AsyncIterable<AgentEvent>;

  /** Resolves after `events` is exhausted. Failures arrive as
   *  `status: 'failed'` with an `error`. */
  result: Promise<TurnResult>;
}

export type AgentEvent =
  /** The main agent started a distinct assistant message. */
  | { kind: 'message_start' }
  /** Agent text as it is produced. A driver without streaming emits one
   *  delta with the whole message. */
  | { kind: 'text_delta'; text: string }
  /** The agent is calling a tool, built-in or `cdk`. Emitted once per call,
   *  as soon as `summary` is known, which can be before the call's input is
   *  complete. `summary` is a plain-language line for the instructor, e.g.
   *  "Writing index.html". */
  | { kind: 'tool_start'; callId: string; name: string; summary: string; category: Exclude<ProgressCategory, 'thinking'> }
  | { kind: 'tool_end'; callId: string; ok: boolean; output?: unknown }
  /** The main agent started a new step, e.g. "Thinking…". Emitted when the
   *  step changes, never on a timer. */
  | { kind: 'status'; text: string; category: ProgressCategory }
  /** Something the instructor should see, e.g. "starting a fresh chat". */
  | { kind: 'notice'; text: string };

/**
 * Why a turn failed. `agent_signed_out`, `agent_billing` and `agent_busy`
 * are the provider refusing the agent's account; `agent_unrestricted` is a
 * session that loaded tools or skills other than those `SessionRequest`
 * allows; `max_steps_exceeded` and `max_budget_exceeded` are the turn's
 * limits; `no_result` and `driver_error` are the agent process ending or
 * failing unexpectedly.
 */
export type TurnErrorCode =
  | 'agent_error'
  | 'agent_signed_out'
  | 'agent_billing'
  | 'agent_busy'
  | 'agent_unrestricted'
  | 'max_steps_exceeded'
  | 'max_budget_exceeded'
  | 'no_result'
  | 'driver_error';

export interface TurnResult {
  status: 'completed' | 'failed' | 'cancelled';
  /** The agent's session id after the turn. */
  sessionId: string | null;
  /** The final agent message for this turn, assembled by the driver. */
  text: string;
  /** `message` is the technical detail, for logs rather than the instructor. */
  error?: { code: TurnErrorCode; message: string };
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    /** Model calls made in this turn. */
    steps?: number;
  };
}
