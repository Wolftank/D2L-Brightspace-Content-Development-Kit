import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { ContentBlock } from '@cdk/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createBuildsRepo } from '../db/builds.js';
import { createEventsRepo } from '../db/events.js';
import { createFilesRepo } from '../db/files.js';
import { createMessagesRepo } from '../db/messages.js';
import { createProjectsRepo, type ProjectsRepo } from '../db/projects.js';
import { projects as projectsTable, turns as turnsTable, users as usersTable, type Turn, type User } from '../db/schema.js';
import { testDb } from '../db/test-db.js';
import { createTurnsRepo } from '../db/turns.js';
import { createUsersRepo } from '../db/users.js';
import { fakeDeps, idleRunner, noAgentSessions, noSessions } from '../test/deps.js';
import { KIT_DIR } from '../kit.js';
import { createEventService } from '../pipeline/events.js';
import { createBuildService } from '../services/builds.js';
import { createAvenueService } from '../services/avenues.js';
import { createFileService } from '../services/files.js';
import { createProjectService, type ProjectServiceDeps } from '../services/projects.js';
import { createTurnService } from '../services/turns.js';
import { createWorkspaceService, type WorkspaceService } from '../services/workspaces.js';
import { createProjectClaims } from '../services/claims.js';
import { captureLog } from '../test/log.js';

describe('project routes', () => {
  let dataDir: string;
  let db: ReturnType<typeof testDb>;
  let owner: User;
  let projectsRepo: ProjectsRepo;
  let workspaces: WorkspaceService;

  function app(
    workspaceService: WorkspaceService = workspaces,
    sessions: ProjectServiceDeps['sessions'] = noSessions,
    driver: ProjectServiceDeps['driver'] = noAgentSessions,
  ) {
    const events = createEventService(createEventsRepo(db));
    const buildsRepo = createBuildsRepo(db);
    const claims = createProjectClaims();
    const deps = fakeDeps({
      users: createUsersRepo(db),
      projects: createProjectService({
        projects: projectsRepo,
        workspaces: workspaceService,
        builds: buildsRepo,
        turns: createTurnsRepo(db),
        events,
        sessions,
        driver,
        claims,
      }),
      avenues: createAvenueService({ projects: projectsRepo, workspaces: workspaceService, turns: createTurnsRepo(db), events, claims }),
      builds: createBuildService({ builds: buildsRepo, projects: projectsRepo, workspaces: workspaceService, events }),
      events,
      turns: createTurnService({ projects: projectsRepo, turns: createTurnsRepo(db), files: createFilesRepo(db), runner: idleRunner, claims }),
      files: createFileService({ projects: projectsRepo, files: createFilesRepo(db), workspaces: workspaceService, claims }),
    });
    return createApp(deps);
  }

  function insertTurn(id: string, projectId: string, status: Turn['status']): Turn {
    return db.insert(turnsTable).values({ id, projectId, messageId: `message-${id}`, status }).returning().get();
  }

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(join(tmpdir(), 'cdk-project-routes-'));
    db = testDb();
    owner = createUsersRepo(db).ensureLocalUser();
    projectsRepo = createProjectsRepo(db);
    workspaces = createWorkspaceService({ dataDir });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  describe('POST /api/projects', () => {
    it('creates a project with no avenue and an empty out/, trimming the title', async () => {
      const res = await request(app()).post('/api/projects').send({ title: '  Cell division practice  ' });

      expect(res.status).toBe(201);
      expect(res.body.project).toMatchObject({
        ownerId: owner.id,
        title: 'Cell division practice',
        avenue: null,
        targetCourse: null,
        sessionId: null,
      });
      const workspaceDir = await workspaces.locate(res.body.project.id);
      expect(await fs.readdir(join(workspaceDir, 'out'))).toEqual([]);
    });

    it('accepts an explicit scorm avenue and ignores fields V1 does not take', async () => {
      const res = await request(app())
        .post('/api/projects')
        .send({ title: 'Cell division practice', avenue: 'scorm', targetCourse: '12345' });

      expect(res.status).toBe(201);
      expect(res.body.project).toMatchObject({ avenue: 'scorm', targetCourse: null });
    });

    it('creates a content-topic project whose out/ holds exactly the content-topic starter', async () => {
      const res = await request(app()).post('/api/projects').send({ title: 'Campus map', avenue: 'topic' });

      expect(res.status).toBe(201);
      expect(res.body.project).toMatchObject({ title: 'Campus map', avenue: 'topic' });
      const starter = join(KIT_DIR, 'skills', 'd2l-content-topic', 'assets', 'starter');
      const out = join(workspaces.pathFor(res.body.project.id), 'out');
      expect((await fs.readdir(out)).sort()).toEqual((await fs.readdir(starter)).sort());
      expect(await fs.readFile(join(out, 'index.html'), 'utf8')).toBe(await fs.readFile(join(starter, 'index.html'), 'utf8'));
    });

    it.each([
      ['a blank title', { title: '   ' }],
      ['a missing title', {}],
      ['an avenue CDK cannot build', { title: 'Cell division practice', avenue: 'widget' }],
    ])('rejects %s with the validation envelope and creates nothing', async (_case, body) => {
      const res = await request(app()).post('/api/projects').send(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(db.select().from(projectsTable).all()).toEqual([]);
    });

    it('leaves no project or workspace behind when workspace setup fails', async () => {
      const brokenKit = createWorkspaceService({ dataDir, kitDir: join(dataDir, 'no-such-kit') });

      const res = await request(app(brokenKit)).post('/api/projects').send({ title: 'Cell division practice', avenue: 'scorm' });

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('internal_error');
      expect(db.select().from(projectsTable).all()).toEqual([]);
      await expect(fs.readdir(join(dataDir, 'projects'))).resolves.toEqual([]);
    });
  });

  describe('PATCH /api/projects/:projectId', () => {
    async function createScorm(): Promise<string> {
      return (await request(app()).post('/api/projects').send({ title: 'Cell division practice', avenue: 'scorm' })).body.project.id;
    }

    it("changes the avenue and replaces out/ with the new avenue's starter", async () => {
      const projectId = await createScorm();
      const outDir = join(workspaces.pathFor(projectId), 'out');
      await fs.writeFile(join(outDir, 'draft.html'), '<p>draft</p>');

      const res = await request(app()).patch(`/api/projects/${projectId}`).send({ avenue: 'topic' });

      expect(res.status).toBe(200);
      expect(res.body.project).toMatchObject({ id: projectId, avenue: 'topic' });
      expect(projectsRepo.getById(projectId)?.avenue).toBe('topic');
      expect(await fs.readdir(outDir)).toEqual(['data.js', 'index.html']);
    });

    it('refuses while a turn is active, for an avenue CDK cannot build, and for an unknown project', async () => {
      const projectId = await createScorm();
      const unbuildable = await request(app()).patch(`/api/projects/${projectId}`).send({ avenue: 'widget' });
      const unknown = await request(app()).patch('/api/projects/no-such-project').send({ avenue: 'topic' });
      insertTurn('turn-1', projectId, 'running');
      const busy = await request(app()).patch(`/api/projects/${projectId}`).send({ avenue: 'topic' });

      expect(unbuildable.body.error).toMatchObject({ code: 'invalid_request' });
      expect(unknown.body.error).toMatchObject({ code: 'not_found' });
      expect(busy.status).toBe(409);
      expect(busy.body.error).toMatchObject({ code: 'turn_active', details: { turnId: 'turn-1' } });
      expect(projectsRepo.getById(projectId)?.avenue).toBe('scorm');
    });

    it('refuses a message and a second change while a change is at work, and takes the message once it ends', async () => {
      const projectId = await createScorm();
      const message = { content: [{ type: 'text', text: 'Make it shorter.' }] };
      let copying = false;
      let finishCopy!: () => void;
      const copyHeld = new Promise<void>((resolve) => { finishCopy = resolve; });
      const server = app({
        ...workspaces,
        startOutput: async (id, avenue) => {
          copying = true;
          await copyHeld;
          await workspaces.startOutput(id, avenue);
        },
      });

      const change = request(server).patch(`/api/projects/${projectId}`).send({ avenue: 'topic' }).then((res) => res);
      await vi.waitFor(() => expect(copying).toBe(true));
      const during = await request(server).post(`/api/projects/${projectId}/messages`).send(message);
      const second = await request(server).patch(`/api/projects/${projectId}`).send({ avenue: 'scorm' });
      finishCopy();

      expect(during.status).toBe(409);
      expect(during.body.error).toMatchObject({ code: 'project_changing', nextStep: 'wait' });
      expect(second.body.error).toMatchObject({ code: 'project_changing' });
      expect((await change).body.project).toMatchObject({ avenue: 'topic' });
      expect((await request(server).post(`/api/projects/${projectId}/messages`).send(message)).status).toBe(202);
    });
  });

  describe('PATCH /api/projects/:projectId with a title', () => {
    async function create(title = 'Cell divison practice'): Promise<string> {
      return (await request(app()).post('/api/projects').send({ title, avenue: 'scorm' })).body.project.id;
    }

    it('renames the project, trimming the title, and leaves its avenue and out/ alone', async () => {
      const projectId = await create();
      const outDir = join(workspaces.pathFor(projectId), 'out');
      await fs.writeFile(join(outDir, 'draft.html'), '<p>draft</p>');
      const before = (await fs.readdir(outDir)).sort();

      const res = await request(app()).patch(`/api/projects/${projectId}`).send({ title: '  Cell division practice  ' });

      expect(res.status).toBe(200);
      expect(res.body.project).toMatchObject({ id: projectId, title: 'Cell division practice', avenue: 'scorm', targetCourse: null });
      expect((await fs.readdir(outDir)).sort()).toEqual(before);
    });

    it('keeps the new title in the database, so a new app instance and the project list show it', async () => {
      const projectId = await create();
      await request(app()).patch(`/api/projects/${projectId}`).send({ title: 'Mitosis review' });

      // Every app() call builds its services afresh over the same database, as a restart does.
      const reopened = await request(app()).get(`/api/projects/${projectId}`);
      const listed = await request(app()).get('/api/projects');

      expect(reopened.body.project.title).toBe('Mitosis review');
      expect(listed.body.items.map((item: { project: { title: string } }) => item.project.title)).toEqual(['Mitosis review']);
    });

    it('sends project.updated with the renamed project', async () => {
      const projectId = await create();

      const res = await request(app()).patch(`/api/projects/${projectId}`).send({ title: 'Mitosis review' });

      const events = createEventService(createEventsRepo(db)).after(projectId, 0);
      expect(events.at(-1)).toMatchObject({ kind: 'project.updated', payload: { project: res.body.project } });
    });

    it.each([
      ['a blank title', { title: '' }],
      ['a title of only spaces', { title: '   ' }],
      ['a title that is not text', { title: 42 }],
      ['a body with neither a title nor an avenue', {}],
      ['a body with only a field V1 does not take', { targetCourse: '12345' }],
    ])('refuses %s with the validation envelope and keeps the old title', async (_case, body) => {
      const projectId = await create();

      const res = await request(app()).patch(`/api/projects/${projectId}`).send(body);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(projectsRepo.getById(projectId)?.title).toBe('Cell divison practice');
    });

    it("returns 404 for another owner's project and an unknown id, and renames nothing", async () => {
      db.insert(usersTable).values({ id: 'someone-else', displayName: 'Someone Else', email: null, role: 'instructor' }).run();
      projectsRepo.create({ id: 'not-yours', ownerId: 'someone-else', title: 'Not yours' });

      for (const id of ['not-yours', 'no-such-project']) {
        const res = await request(app()).patch(`/api/projects/${id}`).send({ title: 'Taken over' });
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('not_found');
      }
      expect(projectsRepo.getById('not-yours')?.title).toBe('Not yours');
      expect(createEventService(createEventsRepo(db)).after('not-yours', 0)).toEqual([]);
    });

    it('renames while a turn is running', async () => {
      const projectId = await create();
      insertTurn('turn-1', projectId, 'running');

      const res = await request(app()).patch(`/api/projects/${projectId}`).send({ title: 'Mitosis review' });

      expect(res.status).toBe(200);
      expect(projectsRepo.getById(projectId)?.title).toBe('Mitosis review');
    });

    it('takes a title and an avenue together, and renames nothing when the avenue change is refused', async () => {
      const projectId = await create();

      const both = await request(app()).patch(`/api/projects/${projectId}`).send({ title: 'Mitosis review', avenue: 'topic' });
      insertTurn('turn-1', projectId, 'running');
      const refused = await request(app()).patch(`/api/projects/${projectId}`).send({ title: 'Something else', avenue: 'scorm' });

      expect(both.body.project).toMatchObject({ title: 'Mitosis review', avenue: 'topic' });
      expect(refused.status).toBe(409);
      expect(projectsRepo.getById(projectId)).toMatchObject({ title: 'Mitosis review', avenue: 'topic' });
    });
  });

  describe('GET /api/projects', () => {
    const message = { content: [{ type: 'text', text: 'Make it shorter.' }] };

    async function createAt(time: string, title: string): Promise<string> {
      vi.setSystemTime(new Date(`2026-10-28T12:00:${time}Z`));
      return (await request(app()).post('/api/projects').send({ title })).body.project.id;
    }

    async function listedTitles(): Promise<string[]> {
      const res = await request(app()).get('/api/projects');
      expect(res.status).toBe(200);
      return res.body.items.map((item: { project: { title: string } }) => item.project.title);
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('is an empty list when the instructor has no projects', async () => {
      const res = await request(app()).get('/api/projects');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ items: [] });
    });

    it("lists only the caller's projects, most recently used first, each with its latest build or null", async () => {
      db.insert(usersTable).values({ id: 'someone-else', displayName: 'Someone Else', email: null, role: 'instructor' }).run();
      projectsRepo.create({ id: 'not-yours', ownerId: 'someone-else', title: 'Not yours' });
      const olderId = await createAt('00', 'Cell division practice');
      await createAt('10', 'Photosynthesis quiz');
      const buildsRepo = createBuildsRepo(db);
      buildsRepo.create({ projectId: olderId, version: 1, avenue: 'scorm' });
      const latest = buildsRepo.create({ projectId: olderId, version: 2, avenue: 'scorm' });

      const res = await request(app()).get('/api/projects');

      expect(res.body.items).toEqual([
        { project: expect.objectContaining({ title: 'Photosynthesis quiz', ownerId: owner.id }), latestBuild: null },
        {
          project: expect.objectContaining({ id: olderId, title: 'Cell division practice' }),
          latestBuild: { id: latest.id, version: 2, status: 'checking', createdAt: latest.createdAt },
        },
      ]);
    });

    it('moves a project to the top when a message is sent', async () => {
      const olderId = await createAt('00', 'Cell division practice');
      await createAt('10', 'Photosynthesis quiz');
      expect(await listedTitles()).toEqual(['Photosynthesis quiz', 'Cell division practice']);

      vi.setSystemTime(new Date('2026-10-28T12:00:20Z'));
      expect((await request(app()).post(`/api/projects/${olderId}/messages`).send(message)).status).toBe(202);

      expect(await listedTitles()).toEqual(['Cell division practice', 'Photosynthesis quiz']);
    });

    it('moves a project to the top when a build finishes', async () => {
      const olderId = await createAt('00', 'Cell division practice');
      await createAt('10', 'Photosynthesis quiz');
      const buildsRepo = createBuildsRepo(db);
      const build = buildsRepo.create({ projectId: olderId, version: 1, avenue: 'scorm' });

      vi.setSystemTime(new Date('2026-10-28T12:00:20Z'));
      buildsRepo.finish(build.id, { status: 'ready', qa: { passed: true, findings: [] }, error: null, outputHash: 'hash-1' });

      expect(await listedTitles()).toEqual(['Cell division practice', 'Photosynthesis quiz']);
    });
  });

  describe('GET /api/projects/:projectId', () => {
    it('returns the project with build summaries, oldest first, and no active turn', async () => {
      const created = await request(app()).post('/api/projects').send({ title: 'Cell division practice' });
      const projectId = created.body.project.id;
      const buildsRepo = createBuildsRepo(db);
      const first = buildsRepo.create({ projectId, version: 1, avenue: 'scorm' });
      const second = buildsRepo.create({ projectId, version: 2, avenue: 'scorm' });
      insertTurn('finished', projectId, 'completed');

      const res = await request(app()).get(`/api/projects/${projectId}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        project: created.body.project,
        builds: [
          { id: first.id, version: 1, status: 'checking', createdAt: first.createdAt },
          { id: second.id, version: 2, status: 'checking', createdAt: second.createdAt },
        ],
      });
    });

    it.each(['queued', 'running'] as const)('includes a %s turn as the active turn', async (status) => {
      const created = await request(app()).post('/api/projects').send({ title: 'Cell division practice' });
      const turn = insertTurn('turn-1', created.body.project.id, status);

      const res = await request(app()).get(`/api/projects/${created.body.project.id}`);

      expect(res.body.activeTurn).toEqual(turn);
    });

    it("returns 404 for another owner's project and for an unknown id", async () => {
      db.insert(usersTable).values({ id: 'someone-else', displayName: 'Someone Else', email: null, role: 'instructor' }).run();
      projectsRepo.create({ id: 'not-yours', ownerId: 'someone-else', title: 'Not yours' });

      for (const id of ['not-yours', 'no-such-project']) {
        const res = await request(app()).get(`/api/projects/${id}`);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('not_found');
      }
    });
  });

  describe('DELETE /api/projects/:projectId', () => {
    const message = { content: [{ type: 'text', text: 'Make it shorter.' }] };

    async function create(title = 'Week 3 quiz'): Promise<string> {
      return (await request(app()).post('/api/projects').send({ title, avenue: 'scorm' })).body.project.id;
    }

    /** Each table with a column that references `projects`, and that column. */
    function tablesReferencingProjects(): Array<{ table: string; column: string }> {
      const tables = db.$client.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
      return tables.flatMap(({ name }) =>
        (db.$client.pragma(`foreign_key_list(${name})`) as Array<{ table: string; from: string }>)
          .filter((key) => key.table === 'projects')
          .map((key) => ({ table: name, column: key.from })),
      );
    }

    function rowsReferencing(projectId: string): Record<string, number> {
      return Object.fromEntries(
        tablesReferencingProjects().map(({ table, column }) => [
          table,
          (db.$client.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`).get(projectId) as { count: number }).count,
        ]),
      );
    }

    /** Stores a message, a finished turn, a build, an event and an uploaded file for the project. */
    async function fill(projectId: string): Promise<void> {
      createMessagesRepo(db).create({ id: `message-${projectId}`, projectId, role: 'instructor', content: message.content as ContentBlock[], turnId: `turn-${projectId}` });
      insertTurn(`turn-${projectId}`, projectId, 'completed');
      createBuildsRepo(db).create({ projectId, version: 1, avenue: 'scorm', turnId: `turn-${projectId}` });
      createEventsRepo(db).insert({ projectId, kind: 'turn.completed', payload: { turnId: `turn-${projectId}` } });
      const upload = await request(app()).post(`/api/projects/${projectId}/files`).attach('file', Buffer.from('Bring a notebook.'), 'rules.txt');
      expect(upload.status).toBe(201);
    }

    /** A promise to hold a step open, and the function that lets it finish. */
    function hold(): { held: Promise<void>; finish: () => void } {
      let finish!: () => void;
      const held = new Promise<void>((resolve) => (finish = resolve));
      return { held, finish };
    }

    it('answers 204 and leaves nothing of the project in any table or under projects/<id>', async () => {
      const projectId = await create();
      const otherId = await create('Week 4 quiz');
      await fill(projectId);
      await fill(otherId);
      const counts = rowsReferencing(projectId);
      expect(Object.keys(counts).sort()).toEqual(['builds', 'events', 'files', 'messages', 'turns']);
      expect(Object.values(counts).every((count) => count > 0)).toBe(true);

      const res = await request(app()).delete(`/api/projects/${projectId}`);

      expect(res.status).toBe(204);
      expect(res.text).toBe('');
      expect(projectsRepo.getById(projectId)).toBeUndefined();
      expect(Object.values(rowsReferencing(projectId))).toEqual([0, 0, 0, 0, 0]);
      await expect(fs.access(join(dataDir, 'projects', projectId))).rejects.toThrow();
      expect(Object.values(rowsReferencing(otherId)).every((count) => count > 0)).toBe(true);
      await expect(fs.access(join(dataDir, 'projects', otherId))).resolves.toBeUndefined();
      expect((await request(app()).get('/api/projects')).body.items.map((item: { project: { id: string } }) => item.project.id)).toEqual([otherId]);
      expect((await request(app()).get(`/api/projects/${projectId}`)).status).toBe(404);
    });

    it("deletes the agent's sessions for the project's workspace before its folder goes", async () => {
      const projectId = await create();
      const workspaceDir = workspaces.pathFor(projectId);
      let folderDuringDelete: boolean | undefined;
      const deleteSessions = vi.fn(async (dir: string) => {
        folderDuringDelete = await fs.access(dir).then(() => true, () => false);
        return 2;
      });
      const logRecords = captureLog();

      const res = await request(app(workspaces, noSessions, { deleteSessions })).delete(`/api/projects/${projectId}`);

      expect(res.status).toBe(204);
      expect(deleteSessions).toHaveBeenCalledWith(workspaceDir);
      expect(folderDuringDelete).toBe(true);
      expect(logRecords).toContainEqual(expect.objectContaining({ msg: 'Project deleted', projectId, agentSessions: 2 }));
    });

    it("keeps the folder when the agent's sessions can't be deleted, and the next start deletes both", async () => {
      const projectId = await create();
      const res = await request(app(workspaces, noSessions, { deleteSessions: async () => { throw new Error('EPERM'); } })).delete(`/api/projects/${projectId}`);

      expect(res.status).toBe(204);
      expect(projectsRepo.getById(projectId)).toBeUndefined();
      await expect(fs.access(join(dataDir, 'projects', projectId))).resolves.toBeUndefined();

      const deleteSessions = vi.fn(async () => 1);
      await createProjectService({
        projects: projectsRepo,
        workspaces,
        builds: createBuildsRepo(db),
        turns: createTurnsRepo(db),
        events: createEventService(createEventsRepo(db)),
        sessions: noSessions,
        driver: { deleteSessions },
        claims: createProjectClaims(),
      }).removeLeftovers();

      expect(deleteSessions).toHaveBeenCalledWith(workspaces.pathFor(projectId));
      await expect(fs.access(join(dataDir, 'projects', projectId))).rejects.toThrow();
    });

    it('logs the deletion with the project id and the request id, never the title', async () => {
      const projectId = await create('Week 3 quiz');
      const logRecords = captureLog();

      await request(app()).delete(`/api/projects/${projectId}`);

      expect(logRecords).toContainEqual(expect.objectContaining({ msg: 'Project deleted', projectId, reqId: expect.anything() }));
      expect(JSON.stringify(logRecords)).not.toContain('Week 3 quiz');
    });

    it.each(['queued', 'running'] as const)('answers 409 turn_active while a turn is %s, and deletes nothing', async (status) => {
      const projectId = await create();
      insertTurn('turn-1', projectId, status);

      const res = await request(app()).delete(`/api/projects/${projectId}`);

      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'turn_active', nextStep: 'wait', details: { turnId: 'turn-1' } });
      expect(projectsRepo.getById(projectId)).toBeDefined();
      await expect(fs.access(join(dataDir, 'projects', projectId))).resolves.toBeUndefined();
    });

    it("answers 404 for another owner's project and an unknown id, and deletes nothing", async () => {
      db.insert(usersTable).values({ id: 'someone-else', displayName: 'Someone Else', email: null, role: 'instructor' }).run();
      projectsRepo.create({ id: 'not-yours', ownerId: 'someone-else', title: 'Not yours' });

      for (const id of ['not-yours', 'no-such-project']) {
        const res = await request(app()).delete(`/api/projects/${id}`);
        expect(res.status).toBe(404);
        expect(res.body.error).toMatchObject({ code: 'not_found', nextStep: 'new_project' });
      }
      expect(projectsRepo.getById('not-yours')).toBeDefined();
    });

    it('refuses a message, an upload, a format change and a second delete that arrive during a delete', async () => {
      const projectId = await create();
      const close = hold();
      let closing = false;
      const server = app(workspaces, {
        close: async () => {
          closing = true;
          await close.held;
        },
      });

      const deleting = request(server).delete(`/api/projects/${projectId}`).then((res) => res);
      await vi.waitFor(() => expect(closing).toBe(true));
      const [sent, uploaded, changed, again] = await Promise.all([
        request(server).post(`/api/projects/${projectId}/messages`).send(message),
        request(server).post(`/api/projects/${projectId}/files`).attach('file', Buffer.from('Bring a notebook.'), 'rules.txt'),
        request(server).patch(`/api/projects/${projectId}`).send({ avenue: 'topic' }),
        request(server).delete(`/api/projects/${projectId}`),
      ]);
      close.finish();

      for (const res of [sent, uploaded, changed, again]) {
        expect(res.status).toBe(404);
        expect(res.body.error).toMatchObject({ code: 'not_found', nextStep: 'new_project' });
      }
      expect((await deleting).status).toBe(204);
      expect(rowsReferencing(projectId)).toEqual({ builds: 0, events: 0, files: 0, messages: 0, turns: 0 });
      await expect(fs.access(join(dataDir, 'projects', projectId))).rejects.toThrow();
    });

    it('answers 409 file_uploading to a delete during an upload, then deletes once the upload ends', async () => {
      const projectId = await create();
      const locate = hold();
      let locating = false;
      const server = app({
        ...workspaces,
        locate: async (id) => {
          locating = true;
          await locate.held;
          return workspaces.locate(id);
        },
      });

      const uploading = request(server).post(`/api/projects/${projectId}/files`).attach('file', Buffer.from('Bring a notebook.'), 'rules.txt').then((res) => res);
      await vi.waitFor(() => expect(locating).toBe(true));
      const during = await request(server).delete(`/api/projects/${projectId}`);
      locate.finish();

      expect(during.status).toBe(409);
      expect(during.body.error).toMatchObject({ code: 'file_uploading', nextStep: 'wait' });
      expect((await uploading).status).toBe(201);
      expect((await request(server).delete(`/api/projects/${projectId}`)).status).toBe(204);
      expect(rowsReferencing(projectId).files).toBe(0);
    });

    it('answers 409 project_changing to a delete during a format change', async () => {
      const projectId = await create();
      const copy = hold();
      let copying = false;
      const server = app({
        ...workspaces,
        startOutput: async (id, avenue) => {
          copying = true;
          await copy.held;
          await workspaces.startOutput(id, avenue);
        },
      });

      const changing = request(server).patch(`/api/projects/${projectId}`).send({ avenue: 'topic' }).then((res) => res);
      await vi.waitFor(() => expect(copying).toBe(true));
      const during = await request(server).delete(`/api/projects/${projectId}`);
      copy.finish();

      expect(during.status).toBe(409);
      expect(during.body.error).toMatchObject({ code: 'project_changing', nextStep: 'wait' });
      expect((await changing).status).toBe(200);
      expect(projectsRepo.getById(projectId)).toBeDefined();
    });

    it('deletes the rows and answers 204 when the folder cannot be removed, and the next start removes the folder', async () => {
      const projectId = await create();
      const logRecords = captureLog();
      const server = app({ ...workspaces, remove: async () => { throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }); } });

      const res = await request(server).delete(`/api/projects/${projectId}`);

      expect(res.status).toBe(204);
      expect(projectsRepo.getById(projectId)).toBeUndefined();
      await expect(fs.access(join(dataDir, 'projects', projectId))).resolves.toBeUndefined();
      expect(logRecords).toContainEqual(expect.objectContaining({ level: 40, projectId, err: expect.objectContaining({ code: 'EBUSY' }) }));
      expect((await request(server).get('/api/projects')).body.items).toEqual([]);

      const nextStart = createProjectService({
        projects: projectsRepo,
        workspaces,
        builds: createBuildsRepo(db),
        turns: createTurnsRepo(db),
        events: createEventService(createEventsRepo(db)),
        sessions: noSessions,
        driver: noAgentSessions,
        claims: createProjectClaims(),
      });
      await nextStart.removeLeftovers();

      await expect(fs.access(join(dataDir, 'projects', projectId))).rejects.toThrow();
      expect(logRecords).toContainEqual(expect.objectContaining({ msg: 'Leftover project folder removed', projectId }));
    });
  });
});
