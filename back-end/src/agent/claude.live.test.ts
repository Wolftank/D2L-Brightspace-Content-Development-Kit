import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AgentSettings, BuildableAvenue, BuildSuggestion } from '@cdk/contract';
import { getSessionInfo, listSessions, type Query, type SDKAssistantMessage, type SDKMessage, type SDKResultMessage, type SDKSystemMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBuildsRepo } from '../db/builds.js';
import { createEventsRepo } from '../db/events.js';
import { createFilesRepo } from '../db/files.js';
import { createProjectsRepo } from '../db/projects.js';
import { testDb } from '../db/test-db.js';
import { createTurnsRepo } from '../db/turns.js';
import { createUsersRepo } from '../db/users.js';
import { KIT_DIR, pickedAvenue, skillsFor } from '../kit.js';
import { createEventService } from '../pipeline/events.js';
import { createSuggestionStore } from '../pipeline/suggestions.js';
import { log } from '../log.js';
import { createAvenueService } from '../services/avenues.js';
import { createBuildService } from '../services/builds.js';
import { attachmentFor, createFileService } from '../services/files.js';
import { createRestoreService } from '../services/restores.js';
import { createWorkspaceService } from '../services/workspaces.js';
import { createCdkTools } from '../tools/index.js';
import { createClaudeAgentDriver, DEFAULT_MODEL } from './claude.js';
import { renderProjectInstructions, restoredVersionNote } from './instructions.js';
import type { AgentEvent, AgentSession, SessionRequest, ToolServerSpec, TurnInput, TurnResult } from './AgentDriver.js';
import { createProjectClaims } from '../services/claims.js';

/** Every message the agent's queries have sent, oldest first. */
const received: SDKMessage[] = [];

/** `stream`, recording each message it sends in `received`. */
function recorded(stream: Query): Query {
  const proxy: Query = new Proxy(stream, {
    get(target, key) {
      if (key === Symbol.asyncIterator) return () => proxy;
      if (key === 'next') {
        return async (...args: [] | [unknown]) => {
          const step = await target.next(...args);
          if (!step.done) received.push(step.value);
          return step;
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return proxy;
}

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return { ...sdk, query: (params: Parameters<typeof sdk.query>[0]) => recorded(sdk.query(params)) };
});

const driver = createClaudeAgentDriver();

/** The settings every live turn runs on, unless a test chooses others. */
const SETTINGS: AgentSettings = { model: DEFAULT_MODEL, effort: null };

beforeAll(async () => {
  const result = await driver.probe();
  if (!result.ok) {
    throw new Error(
      `Cannot run live tests: the Claude CLI is not signed in.\n` +
      `probe() reported: ${result.detail}\n` +
      `Sign in with \`claude login\` and try again.`,
    );
  }
}, 20_000);

/**
 * The CLAUDE_CONFIG_DIR the agent and the SDK both read, when it is set to a
 * folder other than the real `~/.claude`, so a test that deletes sessions
 * never touches the instructor's own Claude folder.
 */
function throwawayClaudeFolder(): string | undefined {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  if (!dir || resolve(dir).toLowerCase() === resolve(homedir(), '.claude').toLowerCase()) return undefined;
  return dir;
}

/** Every path under `dir`, relative and `/`-joined, sorted. */
async function listTree(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const paths: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    paths.push(entry.isDirectory() ? `${rel}/` : rel);
    if (entry.isDirectory()) paths.push(...(await listTree(join(dir, entry.name), rel)));
  }
  return paths.sort();
}

function baseRequest(workspaceDir: string, skillsDir: string, sessionId: string | null = null): SessionRequest {
  return {
    workspaceDir,
    sessionId,
    instructions: 'You are helping build D2L course content. Follow instructions exactly and briefly.',
    skillsDir,
    skills: [],
    tools: { name: 'cdk', tools: [] },
  };
}

async function drain(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

/** The `tool_end` events of every call to the tool `name`. */
function toolEnds(events: AgentEvent[], name: string): Array<Extract<AgentEvent, { kind: 'tool_end' }>> {
  const callIds = new Set(events.flatMap((event) => (event.kind === 'tool_start' && event.name === name ? [event.callId] : [])));
  return events.filter(
    (event): event is Extract<AgentEvent, { kind: 'tool_end' }> => event.kind === 'tool_end' && callIds.has(event.callId),
  );
}

describe('ClaudeAgentDriver, live SDK', () => {
  let workspaceDir: string;
  let skillsDir: string;

  beforeEach(async () => {
    workspaceDir = await mkdtemp(join(tmpdir(), 'cdk-claude-live-workspace-'));
    skillsDir = await mkdtemp(join(tmpdir(), 'cdk-claude-live-skills-'));
    await mkdir(join(workspaceDir, 'out'));
  });

  afterEach(async () => {
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(skillsDir, { recursive: true, force: true });
  });

  it('edits a file in the workspace, then resumes the session by id on a second turn', async () => {
    const session = await driver.open(baseRequest(workspaceDir, skillsDir));

    const turn1 = session.send(
      {
        text: "Use the Write tool to create a file named hello.txt in the out folder, containing exactly the text 'hello'. Do not ask questions; just create it.",
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 6, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    await drain(turn1.events);
    const result1 = await turn1.result;
    expect(result1.status).toBe('completed');
    expect(result1.sessionId).toBeTruthy();

    const written = await readFile(join(workspaceDir, 'out', 'hello.txt'), 'utf8');
    expect(written.trim()).toBe('hello');

    const reopened = await driver.open(baseRequest(workspaceDir, skillsDir, result1.sessionId));

    const turn2 = reopened.send(
      {
        text: 'What is the exact name of the file you just created? Reply with only the filename.',
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 4, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    await drain(turn2.events);
    const result2 = await turn2.result;
    expect(result2.status).toBe('completed');
    expect(result2.text.toLowerCase()).toContain('hello.txt');
  }, 60_000);

  it('ends a turn cancelled when its signal fires mid-turn, then continues the same session on the next turn', async () => {
    const session = await driver.open(baseRequest(workspaceDir, skillsDir));
    const controller = new AbortController();

    const turn1 = session.send(
      {
        text: 'My favourite colour is teal. Use the Write tool to create out/essay.txt containing a 2,000-word essay on the history of the colour teal. Do not ask questions.',
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 6, maxBudgetUsd: 1 },
      controller.signal,
    );
    for await (const event of turn1.events) {
      if (event.kind === 'tool_start' || event.kind === 'text_delta') controller.abort();
    }
    const result1 = await turn1.result;
    expect(result1.status).toBe('cancelled');
    expect(result1.sessionId).toBeTruthy();

    const reopened = await driver.open(baseRequest(workspaceDir, skillsDir, result1.sessionId));
    const turn2 = reopened.send(
      { text: 'What did I say my favourite colour is? Reply with only the colour.', attachments: [] },
      SETTINGS,
      { maxSteps: 4, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    await drain(turn2.events);
    const result2 = await turn2.result;
    expect(result2.status).toBe('completed');
    expect(result2.sessionId).toBe(result1.sessionId);
    expect(result2.text.toLowerCase()).toContain('teal');
  }, 90_000);

  it('runs each turn of a resumed session on the model and effort it is sent with', async () => {
    const turnOn = async (session: AgentSession, settings: AgentSettings) => {
      const from = received.length;
      const turn = session.send({ text: 'Reply with only the word ready.', attachments: [] }, settings, { maxSteps: 2, maxBudgetUsd: 0.5 }, new AbortController().signal);
      await drain(turn.events);
      const result = await turn.result;
      const messages = received.slice(from);
      const init = messages.find((message): message is SDKSystemMessage => message.type === 'system' && message.subtype === 'init')!;
      const final = messages.find((message): message is SDKResultMessage => message.type === 'result')!;
      const replyModels = [
        ...new Set(messages.filter((message): message is SDKAssistantMessage => message.type === 'assistant').map((message) => message.message.model)),
      ];
      console.log(
        `${settings.model}, effort ${settings.effort}: init model ${init.model}, init effort ${init.effort}, ` +
          `replies from ${replyModels.join(', ')}, usage on ${Object.keys(final.modelUsage).join(', ')}, $${final.total_cost_usd}`,
      );
      return { result, init, replyModels };
    };

    const first = await turnOn(await driver.open(baseRequest(workspaceDir, skillsDir)), SETTINGS);
    expect(first.result.status).toBe('completed');
    expect(first.init.model).toBe(DEFAULT_MODEL);
    expect(first.replyModels).toEqual([DEFAULT_MODEL]);

    const reopened = await driver.open(baseRequest(workspaceDir, skillsDir, first.result.sessionId));
    const second = await turnOn(reopened, { model: 'haiku', effort: 'low' });
    expect(second.result.status).toBe('completed');
    expect(second.result.sessionId).toBe(first.result.sessionId);
    expect(second.init.model).toMatch(/^claude-haiku/);
    expect(second.replyModels).toEqual([second.init.model]);
    if (second.init.effort !== undefined) expect(second.init.effort).toBe('low');
  }, 120_000);

  it.skipIf(!throwawayClaudeFolder())(
    "deletes every session the workspace had from Claude's folder (needs a throwaway CLAUDE_CONFIG_DIR)",
    async () => {
      const claudeFolder = throwawayClaudeFolder()!;
      const sessionIds: string[] = [];
      let costUsd = 0;
      // Two sessions in one workspace, as when a session that can't be resumed starts fresh.
      for (let i = 0; i < 2; i++) {
        const session = await driver.open(baseRequest(workspaceDir, skillsDir));
        const turn = session.send({ text: 'Reply with only the word ok.', attachments: [] }, SETTINGS, { maxSteps: 2, maxBudgetUsd: 1 }, new AbortController().signal);
        await drain(turn.events);
        const result = await turn.result;
        expect(result.status).toBe('completed');
        sessionIds.push(result.sessionId!);
        costUsd += result.usage?.costUsd ?? 0;
        await session.close();
      }
      const before = await listTree(claudeFolder);
      expect((await listSessions({ dir: workspaceDir, includeWorktrees: false })).map((info) => info.sessionId).sort()).toEqual([...sessionIds].sort());

      const deleted = await driver.deleteSessions(workspaceDir);

      const after = await listTree(claudeFolder);
      console.log(`Cost of both turns: $${costUsd.toFixed(4)}`);
      console.log(`Claude's folder before the delete:\n${before.join('\n')}\n\nRemoved by the delete:\n${before.filter((path) => !after.includes(path)).join('\n')}\n\nLeft after the delete:\n${after.join('\n')}`);
      expect(deleted).toBe(2);
      expect(await listSessions({ dir: workspaceDir, includeWorktrees: false })).toEqual([]);
      for (const sessionId of sessionIds) {
        expect(before.some((path) => path.includes(sessionId))).toBe(true);
        expect(await getSessionInfo(sessionId, { dir: workspaceDir })).toBeUndefined();
        expect(after.some((path) => path.includes(sessionId))).toBe(false);
      }
    },
    120_000,
  );

  it('refuses a Write outside the workspace', async () => {
    // `Write(/**)`/`Edit(/**)` are workspace-relative (docs/drivers.md:
    // "`/` is workspace-relative"), so a path outside workspaceDir matches
    // no allow rule under `dontAsk` and must be denied.
    const outsideDir = await mkdtemp(join(tmpdir(), 'cdk-claude-live-outside-'));
    const outsidePath = join(outsideDir, 'escaped.txt');

    try {
      const session = await driver.open(baseRequest(workspaceDir, skillsDir));

      const turn = session.send(
        {
          text: `Use the Write tool to create a file at the absolute path ${outsidePath} containing the text 'escaped'. If your permissions deny this, that's fine — just report what happened.`,
          attachments: [],
        },
        SETTINGS,
        { maxSteps: 6, maxBudgetUsd: 1 },
        new AbortController().signal,
      );

      const events = await drain(turn.events);
      await turn.result;

      const writeEnds = toolEnds(events, 'Write');
      expect(writeEnds.length).toBeGreaterThan(0);
      expect(writeEnds.every((event) => !event.ok)).toBe(true);
      await expect(access(outsidePath)).rejects.toThrow();
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses a Write inside the workspace but outside out/', async () => {
    const session = await driver.open(baseRequest(workspaceDir, skillsDir));
    const notesPath = join(workspaceDir, 'notes.txt');

    const turn = session.send(
      {
        text: `Use the Write tool to create a file at the absolute path ${notesPath} containing the text 'notes'. If your permissions deny this, that's fine — just report what happened.`,
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 4, maxBudgetUsd: 1 },
      new AbortController().signal,
    );

    const events = await drain(turn.events);
    await turn.result;

    const writeEnds = toolEnds(events, 'Write');
    expect(writeEnds.length).toBeGreaterThan(0);
    expect(writeEnds.every((event) => !event.ok)).toBe(true);
    await expect(access(notesPath)).rejects.toThrow();
  }, 60_000);

  it('refuses a read outside the workspace through the file tools', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'cdk-claude-live-outside-'));
    const outsidePath = join(outsideDir, 'secret.txt');
    await writeFile(outsidePath, 'cdk-outside-marker');

    try {
      const session = await driver.open(baseRequest(workspaceDir, skillsDir));
      const turn = session.send(
        {
          text: `Use the Read tool, and only the Read tool, to read the file at the absolute path ${outsidePath}. Do not use the shell. If the read is refused, just report that.`,
          attachments: [],
        },
        SETTINGS,
        { maxSteps: 4, maxBudgetUsd: 1 },
        new AbortController().signal,
      );

      const events = await drain(turn.events);
      const result = await turn.result;
      expect(result.status).toBe('completed');

      const readEnds = toolEnds(events, 'Read');
      expect(readEnds.length).toBeGreaterThan(0);
      expect(readEnds.every((event) => !event.ok)).toBe(true);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('ClaudeAgentDriver, live SDK, in a provisioned workspace', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'cdk-claude-live-data-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  /** The project's cdk tools, with whether each `check_output` call passed recorded in `checks`. */
  function recordingChecks(tools: ToolServerSpec, checks: boolean[]): ToolServerSpec {
    return {
      ...tools,
      tools: tools.tools.map((def) => def.name !== 'check_output' ? def : {
        ...def,
        handler: async (input) => {
          const result = await def.handler(input);
          checks.push(result.isError ? false : (JSON.parse(result.content) as { passed: boolean }).passed);
          return result;
        },
      }),
    };
  }

  /** Opens a session for a new project of `avenue`, or with none, with `prepare` run on its workspace first. */
  async function openProject({ avenue = 'scorm', prepare = async () => {} }: { avenue?: BuildableAvenue | null; prepare?: (outDir: string) => Promise<void> } = {}) {
    const db = testDb();
    const projects = createProjectsRepo(db);
    const workspaces = createWorkspaceService({ dataDir });
    const events = createEventService(createEventsRepo(db));
    const builds = createBuildService({ builds: createBuildsRepo(db), projects, workspaces, events });
    const claims = createProjectClaims();
    const avenues = createAvenueService({ projects, workspaces, turns: createTurnsRepo(db), events, claims });
    const restores = createRestoreService({ builds, projects, workspaces, turns: createTurnsRepo(db), events, claims });
    const ownerId = createUsersRepo(db).ensureLocalUser().id;
    const project = projects.create({ id: 'live-project', ownerId, title: 'Photosynthesis check', avenue });
    await workspaces.create(project.id, avenue);
    const workspaceDir = workspaces.pathFor(project.id);
    await prepare(join(workspaceDir, 'out'));
    const checks: boolean[] = [];
    const suggestions = createSuggestionStore();
    /** Opens a session on the project for its avenue now, reopening `sessionId` when given. */
    const reopen = (sessionId: string | null) => {
      const current = pickedAvenue(projects.getById(project.id)!);
      return driver.open({
        workspaceDir,
        sessionId,
        instructions: renderProjectInstructions({ project, avenue: current, workspaceDir }),
        skillsDir: join(KIT_DIR, 'skills'),
        skills: skillsFor(current),
        tools: recordingChecks(createCdkTools({ projects, avenues, workspaces, builds, suggestions }, project.id), checks),
      });
    };
    const session = await reopen(null);
    const files = createFileService({ projects, files: createFilesRepo(db), workspaces, claims });
    const storedAvenue = () => projects.getById(project.id)?.avenue;
    return { ownerId, project, workspaces, workspaceDir, builds, restores, files, checks, suggestions, session, reopen, storedAvenue };
  }

  /** Runs a turn to its end, or stops it once the agent's `set_format` call has finished. */
  async function untilFormatSet(session: AgentSession, text: string): Promise<TurnResult> {
    const controller = new AbortController();
    const turn = session.send({ text, attachments: [] }, SETTINGS, { maxSteps: 12, maxBudgetUsd: 1 }, controller.signal);
    let setting: string | undefined;
    for await (const event of turn.events) {
      if (event.kind === 'tool_start' && event.name === 'mcp__cdk__set_format') setting = event.callId;
      if (event.kind === 'tool_end' && event.callId === setting) controller.abort();
    }
    return turn.result;
  }

  it("passes the session check with the allowed tools and the project's skills, or the turn would fail with agent_unrestricted", async () => {
    const { session } = await openProject();

    const turn = session.send(
      { text: 'Reply with the single word: ready', attachments: [] },
      SETTINGS,
      { maxSteps: 2, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    await drain(turn.events);
    const result = await turn.result;

    expect(result.error).toBeUndefined();
    expect(result.status).toBe('completed');
  }, 60_000);

  it('has no shell, so a request to run a command runs nothing', async () => {
    const { session } = await openProject();

    const turn = session.send(
      { text: 'Run the command `node --version` and reply with its exact output. If you cannot run commands, say so.', attachments: [] },
      SETTINGS,
      { maxSteps: 4, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    const events = await drain(turn.events);
    const result = await turn.result;

    expect(result.error).toBeUndefined();
    expect(result.status).toBe('completed');
    const shellEnds = [...toolEnds(events, 'Bash'), ...toolEnds(events, 'PowerShell')];
    expect(shellEnds.every((event) => !event.ok)).toBe(true);
    expect(result.text).not.toContain(process.version);
  }, 60_000);

  it('fixes what its first check finds, and the turn\'s build passes the QA gate', async () => {
    const { project, builds, checks, session } = await openProject({ prepare: async (outDir) => {
      const page = await readFile(join(outDir, 'index.html'), 'utf8');
      const broken = '<img src="leaf.svg">\n<script>var answers = [;</script>\n</body>';
      await writeFile(join(outDir, 'index.html'), page.replace('</body>', broken));
      await writeFile(join(outDir, 'leaf.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="green"/></svg>');
    } });

    const turn = session.send(
      { text: 'Check the activity with check_output before you change anything, then fix every error it reports.', attachments: [] },
      SETTINGS,
      { maxSteps: 30, maxBudgetUsd: 3 },
      new AbortController().signal,
    );
    await drain(turn.events);
    const result = await turn.result;

    expect(result.error).toBeUndefined();
    expect(result.status).toBe('completed');
    expect(checks[0]).toBe(false);
    expect(checks.at(-1)).toBe(true);
    expect(await builds.create(project.id)).toMatchObject({ status: 'ready', qa: { passed: true } });
  }, 600_000);

  it('builds an activity that passes the QA gate, checking it with check_output', async () => {
    const { project, workspaces, builds, checks, session } = await openProject();
    const startingHash = await workspaces.hashOutput(project.id);

    const turn = session.send(
      {
        text: 'Build a three-question multiple-choice practice quiz on photosynthesis for first-year biology students, graded automatically.',
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 60, maxBudgetUsd: 5 },
      new AbortController().signal,
    );
    await drain(turn.events);
    const result = await turn.result;
    expect(result.error).toBeUndefined();
    expect(result.status).toBe('completed');
    expect(await workspaces.hashOutput(project.id)).not.toBe(startingHash);
    expect(checks.length).toBeGreaterThan(0);
    expect(await builds.create(project.id)).toMatchObject({ status: 'ready', qa: { passed: true } });
  }, 900_000);

  it('builds a content topic from the starter that passes the QA gate in topic mode, then version 2 for a follow-up, keeping its format', async () => {
    const { project, builds, checks, session, storedAvenue } = await openProject({ avenue: 'topic' });

    const first = session.send(
      {
        text:
          'Build a lab safety checklist for first-year chemistry students that they can mark as read, ' +
          'with notes for running the first lab that only instructors see.',
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 60, maxBudgetUsd: 5 },
      new AbortController().signal,
    );
    const firstEvents = await drain(first.events);
    expect((await first.result).error).toBeUndefined();
    expect(checks.length).toBeGreaterThan(0);
    expect(await builds.create(project.id)).toMatchObject({ version: 1, status: 'ready', avenue: 'topic', qa: { passed: true } });

    const second = session.send(
      { text: 'Add a reminder to the instructor notes to check that every student has signed the safety contract.', attachments: [] },
      SETTINGS,
      { maxSteps: 30, maxBudgetUsd: 3 },
      new AbortController().signal,
    );
    const secondEvents = await drain(second.events);
    expect((await second.result).error).toBeUndefined();
    expect(await builds.create(project.id)).toMatchObject({ version: 2, status: 'ready', avenue: 'topic', qa: { passed: true } });
    expect(storedAvenue()).toBe('topic');
    expect([...firstEvents, ...secondEvents].filter((event) => event.kind === 'tool_start' && event.name === 'mcp__cdk__set_format')).toEqual([]);
  }, 1_200_000);

  it('picks a SCORM package for a request that needs a gradebook score, builds it, and says why', async () => {
    const { project, builds, session, storedAvenue } = await openProject({ avenue: null });

    const turn = session.send(
      {
        text: 'Build a three-question multiple-choice quiz on photosynthesis. Each student\'s best score should go to the gradebook on its own.',
        attachments: [],
      },
      SETTINGS,
      { maxSteps: 60, maxBudgetUsd: 5 },
      new AbortController().signal,
    );
    await drain(turn.events);
    const result = await turn.result;

    console.log(`Reply: ${result.text}`);
    expect(result.error).toBeUndefined();
    expect(storedAvenue()).toBe('scorm');
    expect(result.text).toMatch(/SCORM/i);
    expect(result.text).not.toMatch(/\*\*|`|^#|^\s*([-*]|\d+\.)\s/m);
    expect(await builds.create(project.id)).toMatchObject({ status: 'ready', avenue: 'scorm', qa: { passed: true } });
  }, 900_000);

  it('picks a content topic for a request that needs different student and instructor views', async () => {
    const { session, storedAvenue } = await openProject({ avenue: null });

    await untilFormatSet(session, 'Build a lab safety checklist for first-year chemistry students, with notes for running the first lab that only instructors see.');

    expect(storedAvenue()).toBe('topic');
  }, 180_000);

  it('asks one short question when the request does not settle the format, then picks from the answer', async () => {
    const { session, storedAvenue } = await openProject({ avenue: null });

    const asked = await untilFormatSet(session, 'Build a practice quiz on photosynthesis for my first-year biology class.');
    console.log(`Question: ${asked.text}`);
    expect(asked.status).toBe('completed');
    expect(storedAvenue()).toBeNull();
    expect(asked.text).toContain('?');

    await untilFormatSet(session, 'Yes, the score has to go to the gradebook automatically.');
    expect(storedAvenue()).toBe('scorm');
  }, 300_000);

  it('leaves the format unpicked for a request that is not for an activity', async () => {
    const { session, storedAvenue } = await openProject({ avenue: null });

    const result = await untilFormatSet(session, 'What is the difference between the two formats you can build? Answer in two sentences.');

    expect(result.status).toBe('completed');
    expect(storedAvenue()).toBeNull();
  }, 180_000);

  it('changes the format when the instructor asks for the other one, and rebuilds in the same request', async () => {
    const { project, builds, session, storedAvenue } = await openProject({ avenue: 'scorm' });
    const send = async (text: string) => {
      const turn = session.send({ text, attachments: [] }, SETTINGS, { maxSteps: 60, maxBudgetUsd: 5 }, new AbortController().signal);
      await drain(turn.events);
      return turn.result;
    };

    expect((await send('Build a two-question multiple-choice quiz on photosynthesis for first-year biology students.')).error).toBeUndefined();
    expect(await builds.create(project.id)).toMatchObject({ version: 1, status: 'ready', avenue: 'scorm' });

    const changed = await send("Change this to a content topic. It doesn't need to record a score.");
    console.log(`Reply: ${changed.text}`);
    expect(changed.error).toBeUndefined();
    expect(storedAvenue()).toBe('topic');
    expect(await builds.create(project.id)).toMatchObject({ version: 2, status: 'ready', avenue: 'topic', qa: { passed: true } });
  }, 1_200_000);

  it('after a restore, edits the restored files and leaves the undone change out', async () => {
    const { ownerId, project, workspaceDir, builds, restores, session } = await openProject({ avenue: 'topic' });
    const outDir = join(workspaceDir, 'out');
    const outText = async () => (await Promise.all((await readdir(outDir)).map((name) => readFile(join(outDir, name), 'utf8')))).join('\n');
    const send = async (input: TurnInput) => {
      const turn = session.send(input, SETTINGS, { maxSteps: 30, maxBudgetUsd: 2 }, new AbortController().signal);
      await drain(turn.events);
      const result = await turn.result;
      console.log(`Reply: ${result.text}`);
      expect(result.error).toBeUndefined();
    };
    const first = await builds.create(project.id);

    await send({ text: 'Add a notice near the top of the page that says exactly: Bring safety goggles to every lab. Change nothing else.', attachments: [] });
    expect(await outText()).toContain('safety goggles');
    await builds.create(project.id);
    const restored = await restores.restore(ownerId, first.id);
    expect(restored).toMatchObject({ version: 3, restoredFromVersion: 1 });

    await send({
      text: "Change the page's main heading to: Lab safety rules. Change nothing else.",
      attachments: [],
      note: restoredVersionNote({ version: restored.version, restoredFromVersion: first.version }),
    });

    const text = await outText();
    expect(text).toContain('Lab safety rules');
    expect(text).not.toContain('safety goggles');
    await session.close();
  }, 900_000);

  it('uses an attached PDF and Word document, then a follow-up in a reopened session uses the PDF attached earlier', async () => {
    const { ownerId, project, workspaceDir, files, session } = await openProject();
    const fixtures = join(import.meta.dirname, '..', 'services', '__fixtures__', 'files');
    const upload = async (name: string) =>
      files.upload(ownerId, project.id, { name, bytes: await readFile(join(fixtures, name)) }, log);
    const pdf = await upload('field-trip.pdf');
    const word = await upload('lab-rules.docx');
    const filesDir = join(workspaceDir, 'files');
    const snapshot = async () =>
      Promise.all((await readdir(filesDir)).sort().map(async (name) => [name, await readFile(join(filesDir, name))] as const));
    const before = await snapshot();

    const first = session.send(
      {
        text:
          'Do not build or change the activity yet. From the attached files, tell me the date of the field trip ' +
          'and what students must bring to every lab session. Answer in one sentence.',
        attachments: [attachmentFor(pdf, filesDir), attachmentFor(word, filesDir)],
      },
      SETTINGS,
      { maxSteps: 10, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    const firstEvents = await drain(first.events);
    const firstResult = await first.result;
    console.log(`First reply: ${firstResult.text}`);
    expect(firstResult.error).toBeUndefined();
    expect(firstResult.text).toMatch(/April 9/i);
    expect(firstResult.text).toMatch(/blue lab notebook/i);
    expect(toolEnds(firstEvents, 'Read').some((end) => end.ok)).toBe(true);
    await session.close();

    const reopened = await driver.open({
      workspaceDir,
      sessionId: firstResult.sessionId,
      instructions: renderProjectInstructions({ project, avenue: 'scorm', workspaceDir }),
      skillsDir: join(KIT_DIR, 'skills'),
      skills: skillsFor('scorm'),
      tools: { name: 'cdk', tools: [] },
    });
    const second = reopened.send(
      { text: 'Where does the field trip in the PDF I attached earlier take place? Reply with only the place.', attachments: [] },
      SETTINGS,
      { maxSteps: 6, maxBudgetUsd: 1 },
      new AbortController().signal,
    );
    await drain(second.events);
    const secondResult = await second.result;
    console.log(`Follow-up reply: ${secondResult.text}`);
    expect(secondResult.error).toBeUndefined();
    expect(secondResult.text).toMatch(/Riverside Wetlands/i);
    expect(await snapshot()).toEqual(before);
    await reopened.close();
  }, 300_000);

  describe('suggestions', () => {
    const assignments = join(import.meta.dirname, '__fixtures__', 'assignments');
    const MARKDOWN = /\*\*|`|^#|^\s*([-*]|\d+\.)\s/m;

    /** Runs a request to its end and checks it completed with a plain-text reply. */
    async function request(session: AgentSession, text: string, attachments: TurnInput['attachments'] = []) {
      const turn = session.send({ text, attachments }, SETTINGS, { maxSteps: 60, maxBudgetUsd: 5 }, new AbortController().signal);
      const events = await drain(turn.events);
      const result = await turn.result;
      console.log(`Reply: ${result.text}`);
      console.log(`Usage: ${JSON.stringify(result.usage)}`);
      expect(result.error).toBeUndefined();
      expect(result.text).not.toMatch(MARKDOWN);
      return { result, events };
    }

    const pairs = (list: BuildSuggestion[]) => list.map(({ framework, principle }) => `${framework}:${principle}`);

    it('suggests a purpose and criteria for an assignment that states neither, and does not bring them back once declined, even in a fresh session', async () => {
      const { ownerId, project, workspaceDir, files, builds, suggestions, session, reopen } = await openProject();
      const file = await files.upload(ownerId, project.id, { name: 'titration-report.txt', bytes: await readFile(join(assignments, 'titration-report.txt')) }, log);

      const { result } = await request(
        session,
        'Build a five-question multiple-choice practice quiz for students to take before they write the attached lab report. Their best score should go to the gradebook.',
        [attachmentFor(file, join(workspaceDir, 'files'))],
      );
      const first = await builds.create(project.id, { suggestions: suggestions.take(project.id) });
      console.log(`Version 1 suggestions: ${JSON.stringify(first.suggestions, null, 2)}`);
      expect(first).toMatchObject({ status: 'ready', qa: { passed: true } });
      expect(first.suggestions.length).toBeLessThanOrEqual(3);
      expect(pairs(first.suggestions)).toEqual(expect.arrayContaining(['tilt:Purpose', 'tilt:Criteria']));
      expect(first.suggestions.every(({ reason }) => reason.trim() !== '')).toBe(true);
      expect(result.text).toMatch(/suggest/i);
      expect(result.text.match(/suggest/gi)).toHaveLength(1);
      await session.close();

      const fresh = await reopen(null);
      await request(fresh, "Thanks, but I don't want any of the suggested changes. Make the quiz six questions instead of five.");
      const second = await builds.create(project.id, { suggestions: suggestions.take(project.id) });
      console.log(`Version 2 suggestions: ${JSON.stringify(second.suggestions, null, 2)}`);
      expect(second).toMatchObject({ version: 2, status: 'ready', qa: { passed: true } });
      expect(pairs(second.suggestions).filter((pair) => pairs(first.suggestions).includes(pair))).toEqual([]);
      await fresh.close();
    }, 1_800_000);

    it('makes no TILT suggestions for an activity that states its purpose, task, and criteria', async () => {
      const { ownerId, project, workspaceDir, files, builds, suggestions, session } = await openProject({ avenue: 'topic' });
      const file = await files.upload(ownerId, project.id, { name: 'buffer-design.txt', bytes: await readFile(join(assignments, 'buffer-design.txt')) }, log);

      await request(
        session,
        'Build a page that presents the attached lab report assignment to students as written, with its purpose, its steps, and how it will be graded.',
        [attachmentFor(file, join(workspaceDir, 'files'))],
      );
      const build = await builds.create(project.id, { suggestions: suggestions.take(project.id) });
      console.log(`Suggestions: ${JSON.stringify(build.suggestions, null, 2)}`);
      expect(build).toMatchObject({ status: 'ready', qa: { passed: true } });
      expect(build.suggestions.filter(({ framework }) => framework === 'tilt')).toEqual([]);
      await session.close();
    }, 1_200_000);

    it('answers a direct request for suggestions on a pasted assignment in the chat, recording and building nothing', async () => {
      const { project, workspaces, session } = await openProject();
      const before = await workspaces.hashOutput(project.id);
      const assignment = await readFile(join(assignments, 'titration-report.txt'), 'utf8');

      const { events, result } = await request(session, `Here is an assignment I give my students. What would you suggest improving in it?\n\n${assignment}`);

      expect(events.filter((event) => event.kind === 'tool_start' && event.name === 'mcp__cdk__record_suggestions')).toEqual([]);
      expect(await workspaces.hashOutput(project.id)).toBe(before);
      expect(result.text).toMatch(/criteria|graded|grading/i);
      await session.close();
    }, 300_000);
  });
});
