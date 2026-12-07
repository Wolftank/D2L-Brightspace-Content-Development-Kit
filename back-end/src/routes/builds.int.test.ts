import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBufferPromise } from 'yauzl';
import type { BuildSuggestion } from '@cdk/contract';
import { createApp } from '../app.js';
import { createBuildsRepo, type BuildsRepo } from '../db/builds.js';
import { createEventsRepo } from '../db/events.js';
import { createFilesRepo } from '../db/files.js';
import type { Db } from '../db/index.js';
import { createProjectsRepo, type ProjectsRepo } from '../db/projects.js';
import { turns as turnsTable, users as usersTable } from '../db/schema.js';
import { testDb } from '../db/test-db.js';
import { createTurnsRepo } from '../db/turns.js';
import { createUsersRepo } from '../db/users.js';
import type { Deps } from '../deps.js';
import { fakeDeps, idleRunner, noAgentSessions, noSessions } from '../test/deps.js';
import { createEventService, type EventService } from '../pipeline/events.js';
import { createBuildService, type BuildService } from '../services/builds.js';
import { createProjectClaims, type ProjectClaims } from '../services/claims.js';
import { createProjectService } from '../services/projects.js';
import { createRestoreService } from '../services/restores.js';
import { createTurnService } from '../services/turns.js';
import { createWorkspaceService, type WorkspaceService } from '../services/workspaces.js';

const SUGGESTION: BuildSuggestion = { framework: 'tilt', principle: 'Criteria', suggestion: 'Show what a strong answer includes.', reason: 'Students do better when they see the criteria first.' };

describe('build routes', () => {
  let dataDir: string;
  let db: Db;
  let projectsRepo: ProjectsRepo;
  let buildsRepo: BuildsRepo;
  let workspaces: WorkspaceService;
  let builds: BuildService;
  let events: EventService;
  let claims: ProjectClaims;
  let deps: Deps;

  async function provisionedProject(id: string, ownerId: string, title: string): Promise<void> {
    await workspaces.create(id, 'scorm');
    projectsRepo.create({ id, ownerId, title, avenue: 'scorm' });
  }

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(join(tmpdir(), 'cdk-build-routes-'));
    db = testDb();
    projectsRepo = createProjectsRepo(db);
    buildsRepo = createBuildsRepo(db);
    workspaces = createWorkspaceService({ dataDir });
    events = createEventService(createEventsRepo(db));
    builds = createBuildService({ builds: buildsRepo, projects: projectsRepo, workspaces, events });
    const turns = createTurnsRepo(db);
    claims = createProjectClaims();
    deps = fakeDeps({
      users: createUsersRepo(db),
      projects: createProjectService({ projects: projectsRepo, workspaces, builds: buildsRepo, turns, events, sessions: noSessions, driver: noAgentSessions, claims }),
      builds,
      events,
      restores: createRestoreService({ builds, projects: projectsRepo, workspaces, turns, events, claims }),
      turns: createTurnService({ projects: projectsRepo, turns, files: createFilesRepo(db), runner: idleRunner, claims }),
    });

    const ownerId = createUsersRepo(db).ensureLocalUser().id;
    await provisionedProject('mine', ownerId, 'Cell division practice');
    db.insert(usersTable).values({ id: 'someone-else', displayName: 'Someone Else', email: null, role: 'instructor' }).run();
    await provisionedProject('not-mine', 'someone-else', 'Not yours');
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  describe('GET /api/builds/:buildId', () => {
    it('returns the build with its QA report and no deployments', async () => {
      const build = await builds.create('mine');

      const res = await request(createApp(deps)).get(`/api/builds/${build.id}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ build, deployments: [] });
      expect(res.body.build.qa.passed).toBe(true);
      expect(res.body.build.suggestions).toEqual([]);
    });

    it("returns 404 for another owner's build and for an unknown id", async () => {
      const others = await builds.create('not-mine');

      for (const id of [others.id, 'no-such-build']) {
        const res = await request(createApp(deps)).get(`/api/builds/${id}`);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('build_not_found');
      }
    });
  });

  describe('GET /api/builds/:buildId/download', () => {
    it('streams the zip as an attachment named after the project, without the QA report', async () => {
      const build = await builds.create('mine');

      const res = await request(createApp(deps))
        .get(`/api/builds/${build.id}/download`)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/zip');
      expect(res.headers['content-disposition']).toBe('attachment; filename="cell-division-practice-v1.zip"');
      const zip = await fromBufferPromise(res.body as Buffer, { lazyEntries: true });
      const names: string[] = [];
      for await (const entry of zip.eachEntry()) names.push(entry.fileName);
      expect(names).toContain('imsmanifest.xml');
      expect(names).not.toContain('qa.json');
    });

    it("names a download after the project's title at the time, so a renamed project's next download uses the new title", async () => {
      const build = await builds.create('mine');
      expect((await request(createApp(deps)).patch('/api/projects/mine').send({ title: 'Mitosis review' })).status).toBe(200);

      const res = await request(createApp(deps))
        .get(`/api/builds/${build.id}/download`)
        .buffer(true)
        .parse((response, done) => {
          response.on('data', () => {});
          response.on('end', () => done(null, null));
        });

      expect(res.headers['content-disposition']).toBe('attachment; filename="mitosis-review-v1.zip"');
    });

    it('releases the zip when the client disconnects mid-download', async () => {
      const build = await builds.create('mine');
      const buildDir = workspaces.buildPathFor('mine', String(build.version));
      for (let i = 0; i < 4; i++) {
        await fs.writeFile(join(buildDir, `media-${i}.bin`), randomBytes(4 * 1024 * 1024));
      }
      let archiveClosed: Promise<unknown> | undefined;
      const server = createApp({
        ...deps,
        builds: {
          get: builds.get,
          previewFile: builds.previewFile,
          download: async (ownerId, buildId) => {
            const download = await builds.download(ownerId, buildId);
            archiveClosed = once(download.stream, 'close');
            return download;
          },
        },
      }).listen(0, '127.0.0.1');

      try {
        await once(server, 'listening');
        const { port } = server.address() as AddressInfo;
        await new Promise<void>((resolve) => {
          const req = http.get(`http://127.0.0.1:${port}/api/builds/${build.id}/download`, (res) => {
            res.once('data', () => {
              req.destroy();
              resolve();
            });
          });
          req.on('error', () => {});
        });

        await archiveClosed;
      } finally {
        server.close();
      }
    });

    it('refuses a build that is not ready', async () => {
      const checking = buildsRepo.create({ projectId: 'mine', version: 1, avenue: 'scorm' });

      const res = await request(createApp(deps)).get(`/api/builds/${checking.id}/download`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('build_not_ready');
    });

    it('refuses a topic build missing a file its page references with 409 build_incomplete', async () => {
      const ownerId = createUsersRepo(db).ensureLocalUser().id;
      await workspaces.create('topic', 'topic');
      projectsRepo.create({ id: 'topic', ownerId, title: 'Campus map', avenue: 'topic' });
      const build = await builds.create('topic');
      await fs.rm(join(workspaces.buildPathFor('topic', '1'), 'data.js'));

      const res = await request(createApp(deps)).get(`/api/builds/${build.id}/download`);

      expect(res.status).toBe(409);
      expect(res.body.error).toMatchObject({ code: 'build_incomplete', details: { missing: ['data.js'] } });
    });

    it("returns 404 for another owner's build, even when it is ready", async () => {
      const others = await builds.create('not-mine');

      const res = await request(createApp(deps)).get(`/api/builds/${others.id}/download`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('build_not_found');
    });
  });

  describe('POST /api/builds/:buildId/restore', () => {
    const outDir = () => join(workspaces.pathFor('mine'), 'out');
    const outFile = (name: string) => join(outDir(), name);
    const buildFile = (version: number, name: string) => join(workspaces.buildPathFor('mine', String(version)), name);

    it('makes version 6 from version 2 of a project at version 5, leaving versions 1 to 5 as they were', async () => {
      const earlier = [];
      for (let version = 1; version <= 5; version++) {
        await fs.writeFile(outFile('notes.txt'), `version ${version}`);
        earlier.push(await builds.create('mine', version === 2 ? { suggestions: [SUGGESTION] } : {}));
      }

      const res = await request(createApp(deps)).post(`/api/builds/${earlier[1]!.id}/restore`);

      expect(res.status).toBe(200);
      expect(res.body.build).toMatchObject({ version: 6, status: 'ready', restoredFromVersion: 2, suggestions: [SUGGESTION], turnId: null });
      expect(await fs.readFile(outFile('notes.txt'), 'utf8')).toBe('version 2');
      expect(await fs.readdir(outDir())).not.toContain('qa.json');
      expect(await fs.readFile(buildFile(6, 'notes.txt'), 'utf8')).toBe('version 2');
      expect(buildsRepo.listByProject('mine').slice(0, 5)).toEqual(earlier);
      expect(earlier.map((build) => build.restoredFromVersion)).toEqual([null, null, null, null, null]);
      for (const { version } of earlier) {
        expect(await fs.readFile(buildFile(version, 'notes.txt'), 'utf8')).toBe(`version ${version}`);
      }
    });

    it("discards output that isn't in a version", async () => {
      const first = await builds.create('mine');
      await fs.writeFile(outFile('draft.txt'), 'not built');

      const res = await request(createApp(deps)).post(`/api/builds/${first.id}/restore`);

      expect(res.body.build).toMatchObject({ version: 2, restoredFromVersion: 1 });
      expect(await fs.readdir(outDir())).not.toContain('draft.txt');
    });

    it('returns the latest build and makes no version when the output already matches the restored version', async () => {
      const first = await builds.create('mine');

      const res = await request(createApp(deps)).post(`/api/builds/${first.id}/restore`);

      expect(res.status).toBe(200);
      expect(res.body.build).toEqual(first);
      expect(buildsRepo.listByProject('mine')).toHaveLength(1);
    });

    it("sets the project's format when the restored version is in the other one, and sends project.updated", async () => {
      const scorm = await builds.create('mine');
      await workspaces.startOutput('mine', 'topic');
      projectsRepo.setAvenue('mine', 'topic');

      const res = await request(createApp(deps)).post(`/api/builds/${scorm.id}/restore`);

      expect(res.body.build).toMatchObject({ version: 2, status: 'ready', avenue: 'scorm', restoredFromVersion: 1 });
      expect(projectsRepo.getById('mine')?.avenue).toBe('scorm');
      const sent = events.after('mine', 0).slice(2);
      expect(sent.map((event) => event.kind)).toEqual(['project.updated', 'build.created', 'build.updated']);
      expect(sent[0]!.payload).toMatchObject({ project: { id: 'mine', avenue: 'scorm' } });
    });

    it("refuses a build that isn't ready, a failed build, an unknown build, and a project with a running request", async () => {
      const ready = await builds.create('mine');
      const failed = buildsRepo.create({ projectId: 'mine', version: 2, avenue: 'scorm' });
      buildsRepo.finish(failed.id, { status: 'failed', qa: null, error: { code: 'copy_failed', message: 'm', nextStep: 'send_again' }, outputHash: null });
      const checking = buildsRepo.create({ projectId: 'mine', version: 3, avenue: 'scorm' });
      const restore = (buildId: string) => request(createApp(deps)).post(`/api/builds/${buildId}/restore`);

      const refusals = [await restore(checking.id), await restore(failed.id), await restore('no-such-build')];
      db.insert(turnsTable).values({ id: 'turn-1', projectId: 'mine', messageId: 'message-1', status: 'running' }).run();
      const busy = await restore(ready.id);

      expect(refusals.map((res) => [res.status, res.body.error.code])).toEqual([
        [409, 'build_not_ready'],
        [409, 'build_failed'],
        [404, 'build_not_found'],
      ]);
      expect(busy.status).toBe(409);
      expect(busy.body.error).toMatchObject({ code: 'turn_active', details: { turnId: 'turn-1' } });
      expect(buildsRepo.listByProject('mine')).toHaveLength(3);
    });

    it("returns 404 for another owner's build, even when it is ready, and restores nothing", async () => {
      const others = await builds.create('not-mine');
      const draft = join(workspaces.pathFor('not-mine'), 'out', 'draft.txt');
      await fs.writeFile(draft, 'not built');

      const res = await request(createApp(deps)).post(`/api/builds/${others.id}/restore`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('build_not_found');
      expect(await fs.readFile(draft, 'utf8')).toBe('not built');
      expect(buildsRepo.listByProject('not-mine')).toHaveLength(1);
    });

    it('refuses a message and a second restore while a restore is at work, and takes the message once it ends', async () => {
      const first = await builds.create('mine');
      await fs.writeFile(outFile('draft.txt'), 'not built');
      const message = { content: [{ type: 'text', text: 'Make it shorter.' }] };
      let restoring = false;
      let finishRestore!: () => void;
      const restoreHeld = new Promise<void>((resolve) => { finishRestore = resolve; });
      const heldWorkspaces: WorkspaceService = {
        ...workspaces,
        restoreOutput: async (id, version) => {
          restoring = true;
          await restoreHeld;
          await workspaces.restoreOutput(id, version);
        },
      };
      const server = createApp({
        ...deps,
        restores: createRestoreService({ builds, projects: projectsRepo, workspaces: heldWorkspaces, turns: createTurnsRepo(db), events, claims }),
      });

      const restore = request(server).post(`/api/builds/${first.id}/restore`).then((res) => res);
      await vi.waitFor(() => expect(restoring).toBe(true));
      const during = await request(server).post('/api/projects/mine/messages').send(message);
      const second = await request(server).post(`/api/builds/${first.id}/restore`);
      finishRestore();

      expect(during.status).toBe(409);
      expect(during.body.error).toMatchObject({ code: 'project_changing', nextStep: 'wait' });
      expect(second.body.error).toMatchObject({ code: 'project_changing' });
      expect((await restore).body.build).toMatchObject({ version: 2, restoredFromVersion: 1 });
      expect((await request(server).post('/api/projects/mine/messages').send(message)).status).toBe(202);
    });
  });
});
