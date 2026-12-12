import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { BuildSuggestion } from '@cdk/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBufferPromise } from 'yauzl';
import { createBuildsRepo, type BuildsRepo } from '../db/builds.js';
import { createEventsRepo } from '../db/events.js';
import { createProjectsRepo } from '../db/projects.js';
import type { Db } from '../db/index.js';
import type { Build, Event } from '../db/schema.js';
import { testDb } from '../db/test-db.js';
import { createUsersRepo } from '../db/users.js';
import { BuildFailed, BuildIncomplete, BuildNotFound } from '../errors.js';
import { KIT_DIR } from '../kit.js';
import { createEventService, type EventService } from '../pipeline/events.js';
import { createBuildService, downloadFilename, type BuildService } from './builds.js';
import { createWorkspaceService, type WorkspaceService } from './workspaces.js';
import { captureLog, type LogRecord } from '../test/log.js';

const BAD_SCORM = join(KIT_DIR, 'qa', 'lint', 'fixtures', 'bad-scorm');
const BAD_TOPIC = join(KIT_DIR, 'qa', 'lint', 'fixtures', 'bad-topic');

const SUGGESTIONS: BuildSuggestion[] = [
  { framework: 'tilt', principle: 'Criteria', suggestion: 'Show what a strong answer includes.', reason: 'Students do better when they see the criteria before they start.' },
  { framework: 'udl', principle: 'Representation', suggestion: 'Add a labeled diagram beside the text.', reason: 'More than one way to present the content reaches more students.' },
];

describe('build service', () => {
  let dataDir: string;
  let db: Db;
  let buildsRepo: BuildsRepo;
  let events: EventService;
  let workspaces: WorkspaceService;
  let builds: BuildService;
  let ownerId: string;
  let projectId: string;
  let logRecords: LogRecord[];

  /** A build service whose QA gate is `lint.js` with the given source. */
  async function withStubGate(source: string, gateTimeoutMs?: number): Promise<BuildService> {
    const kitDir = join(dataDir, 'stub-kit');
    await fs.mkdir(join(kitDir, 'qa', 'lint'), { recursive: true });
    await fs.writeFile(join(kitDir, 'qa', 'lint', 'lint.js'), source);
    return createService({ kitDir, gateTimeoutMs });
  }

  function createService(options: { kitDir?: string; gateTimeoutMs?: number } = {}): BuildService {
    return createBuildService({
      builds: buildsRepo,
      projects: createProjectsRepo(db),
      workspaces,
      events,
      ...options,
    });
  }

  async function replaceOutput(fromDir: string): Promise<void> {
    const outDir = join(workspaces.pathFor(projectId), 'out');
    await fs.rm(outDir, { recursive: true });
    await fs.cp(fromDir, outDir, { recursive: true });
  }

  beforeEach(async () => {
    logRecords = captureLog();
    dataDir = await fs.mkdtemp(join(tmpdir(), 'cdk-builds-'));
    db = testDb();
    buildsRepo = createBuildsRepo(db);
    events = createEventService(createEventsRepo(db));
    workspaces = createWorkspaceService({ dataDir });
    ownerId = createUsersRepo(db).ensureLocalUser().id;
    projectId = createProjectsRepo(db).create({ id: 'project-1', ownerId, title: 'Cell division practice', avenue: 'scorm' }).id;
    await workspaces.create(projectId, 'scorm');
    builds = createService();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  describe('create', () => {
    it('produces a ready build whose report passes for the SCORM starter', async () => {
      const build = await builds.create(projectId, { turnId: 'turn-1' });

      expect(build).toMatchObject({ projectId, version: 1, status: 'ready', avenue: 'scorm', turnId: 'turn-1', error: null });
      expect(build.qa?.passed).toBe(true);
    });

    it('stores no suggestions when given none', async () => {
      expect((await builds.create(projectId)).suggestions).toEqual([]);
    });

    it('keeps its suggestions from build.created on, with the QA result and status a build without them gets', async () => {
      await replaceOutput(BAD_SCORM);
      const payloads: unknown[] = [];
      events.subscribe(projectId, (event) => payloads.push(event.payload));

      const without = await builds.create(projectId);
      const withSuggestions = await builds.create(projectId, { turnId: 'turn-2', suggestions: SUGGESTIONS });

      expect(withSuggestions.suggestions).toEqual(SUGGESTIONS);
      expect(buildsRepo.get(withSuggestions.id)?.suggestions).toEqual(SUGGESTIONS);
      expect(payloads.slice(2)).toMatchObject([{ build: { status: 'checking', suggestions: SUGGESTIONS } }, { build: { suggestions: SUGGESTIONS } }]);
      expect({ status: withSuggestions.status, qa: withSuggestions.qa, error: withSuggestions.error }).toEqual({
        status: without.status,
        qa: without.qa,
        error: without.error,
      });
    });

    it('produces a failed build with findings, each with its `because` and its explanation, for fixtures/bad-scorm', async () => {
      await replaceOutput(BAD_SCORM);

      const build = await builds.create(projectId);

      expect(build.status).toBe('failed');
      expect(build.qa?.passed).toBe(false);
      expect(build.error).toMatchObject({ code: 'qa_failed' });
      const manifestFinding = build.qa?.findings.find((f) => f.rule === 'scorm/manifest');
      expect(manifestFinding).toMatchObject({ severity: 'error', file: 'imsmanifest.xml', line: null });
      expect(manifestFinding?.because).toEqual(expect.any(String));
      expect(manifestFinding?.explanation).toMatch(/^D2L may refuse this activity/);
    });

    it('assigns versions 1, 2, 3 and keeps each version’s files', async () => {
      const first = await builds.create(projectId);
      const firstIndex = await fs.readFile(join(workspaces.buildPathFor(projectId, '1'), 'index.html'), 'utf8');

      const outIndex = join(workspaces.pathFor(projectId), 'out', 'index.html');
      await fs.writeFile(outIndex, firstIndex.replace('</body>', '<p>edited</p></body>'));
      const second = await builds.create(projectId);
      const third = await builds.create(projectId);

      expect([first.version, second.version, third.version]).toEqual([1, 2, 3]);
      expect(await fs.readFile(join(workspaces.buildPathFor(projectId, '1'), 'index.html'), 'utf8')).toBe(firstIndex);
      expect(await fs.readFile(join(workspaces.buildPathFor(projectId, '2'), 'index.html'), 'utf8')).toContain(
        '<p>edited</p>',
      );
    });

    it('fails a build whose copy fails, using up its version without blocking the next build', async () => {
      await fs.mkdir(workspaces.buildPathFor(projectId, '1'), { recursive: true });
      const kinds: string[] = [];
      events.subscribe(projectId, (event) => kinds.push(event.kind));

      const failed = await builds.create(projectId);
      const next = await builds.create(projectId);

      expect(failed).toMatchObject({ version: 1, status: 'failed', qa: null, error: { code: 'copy_failed' }, outputHash: null });
      expect(kinds.slice(0, 2)).toEqual(['build.created', 'build.updated']);
      expect(next).toMatchObject({ version: 2, status: 'ready' });
    });

    it('stores the hash of the output it copied', async () => {
      const outputHash = await workspaces.hashOutput(projectId);

      const build = await builds.create(projectId);

      expect(build.outputHash).toBe(outputHash);
      expect(builds.latest(projectId)).toEqual(build);
    });

    it('gives concurrent builds of one project distinct versions', async () => {
      const [first, second] = await Promise.all([builds.create(projectId), builds.create(projectId)]);

      expect([first.version, second.version].sort()).toEqual([1, 2]);
      expect([first.status, second.status]).toEqual(['ready', 'ready']);
    });

    it('saves the report as qa.json in the build directory and on the build', async () => {
      const build = await builds.create(projectId);

      const stored = JSON.parse(await fs.readFile(join(workspaces.buildPathFor(projectId, '1'), 'qa.json'), 'utf8'));
      expect(stored).toEqual(build.qa);
      expect(buildsRepo.get(build.id)?.qa).toEqual(build.qa);
    });

    it('emits build.created as checking, then build.updated after the final status is saved', async () => {
      const received: { event: Event; storedStatus: string | undefined }[] = [];
      events.subscribe(projectId, (event) => {
        const { build } = event.payload as { build: Build };
        received.push({ event, storedStatus: buildsRepo.get(build.id)?.status });
      });

      const build = await builds.create(projectId, { turnId: 'turn-1' });

      expect(received.map(({ event }) => event.kind)).toEqual(['build.created', 'build.updated']);
      const [created, updated] = received;
      expect((created!.event.payload as { build: Build }).build.status).toBe('checking');
      expect(updated!.event.payload).toEqual({ build });
      expect(updated!.storedStatus).toBe('ready');
      expect(updated!.event.turnId).toBe('turn-1');
    });

    it('produces ready when the gate reports only warnings, keeping each finding', async () => {
      const report = {
        pass: true,
        errorCount: 0,
        findings: [
          { rule: 'a11y/alt', severity: 'warn', file: 'index.html', line: 12, message: 'm', because: 'b', explanation: 'e', unverified: true },
        ],
      };
      const service = await withStubGate(`process.stdout.write(${JSON.stringify(JSON.stringify(report))});`);

      const build = await service.create(projectId);

      expect(build.status).toBe('ready');
      expect(build.qa).toEqual({
        passed: true,
        findings: [{ rule: 'a11y/alt', severity: 'warn', file: 'index.html', line: 12, message: 'm', because: 'b', explanation: 'e' }],
      });
    });

    it('fails with an error when the gate prints something other than JSON', async () => {
      const service = await withStubGate(`process.stdout.write('not json');`);

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null, error: { code: 'gate_invalid_output' } });
    });

    it('fails with an error when the report has an unexpected shape', async () => {
      const service = await withStubGate(`process.stdout.write(JSON.stringify({ pass: 'yes' }));`);

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null, error: { code: 'gate_invalid_output' } });
    });

    it('fails with an error when the gate process crashes', async () => {
      const service = await withStubGate(`throw new Error('boom');`);

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null, error: { code: 'gate_crashed' } });
    });

    it('fails with a plain error when the gate exits with an unexpected code, logging what the gate printed', async () => {
      const service = await withStubGate(`console.error('Could not read tenant-profile.json'); process.exitCode = 2;`);

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null });
      expect(build.error).toEqual({ code: 'gate_crashed', message: "The QA check couldn't finish on this build.", nextStep: 'send_again' });
      expect(logRecords).toContainEqual(
        expect.objectContaining({ projectId, buildId: build.id, code: 'gate_crashed', detail: expect.stringContaining('Could not read tenant-profile.json') }),
      );
      expect(logRecords).toContainEqual(expect.objectContaining({ projectId, buildId: build.id, msg: 'Build checked', status: 'failed', errorCode: 'gate_crashed' }));
    });

    it('fails with an error when the gate runs past its timeout', async () => {
      const service = await withStubGate(`setInterval(() => {}, 1000);`, 200);

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null, error: { code: 'gate_crashed' } });
    });

    it('fails with an error when the exit code contradicts a passing report', async () => {
      const service = await withStubGate(
        `process.stdout.write(JSON.stringify({ pass: true, findings: [] })); process.exitCode = 1;`,
      );

      const build = await service.create(projectId);

      expect(build).toMatchObject({ status: 'failed', qa: null, error: { code: 'gate_inconsistent' } });
    });
  });

  describe('a content topic', () => {
    const topicId = 'topic-1';

    beforeEach(async () => {
      createProjectsRepo(db).create({ id: topicId, ownerId, title: 'Campus map', avenue: 'topic' });
      await workspaces.create(topicId, 'topic');
    });

    it('builds the content-topic starter as a ready topic build, checked with the topic rules', async () => {
      const build = await builds.create(topicId, { turnId: 'turn-1' });

      expect(build).toMatchObject({ projectId: topicId, version: 1, status: 'ready', avenue: 'topic', error: null });
      expect(build.qa?.passed).toBe(true);
      expect(build.qa?.findings.filter((f) => f.rule.startsWith('scorm/'))).toEqual([]);
    });

    it('fails a topic build with qa_failed and the topic findings for fixtures/bad-topic', async () => {
      const outDir = join(workspaces.pathFor(topicId), 'out');
      await fs.rm(outDir, { recursive: true });
      await fs.cp(BAD_TOPIC, outDir, { recursive: true });

      const build = await builds.create(topicId);

      expect(build).toMatchObject({ status: 'failed', avenue: 'topic', error: { code: 'qa_failed', nextStep: 'ask_for_fix' } });
      const rules = build.qa?.findings.map((f) => f.rule);
      expect(rules).toEqual(expect.arrayContaining(['topic/no-static-script-src', 'shared/missing-assets']));
      expect(rules?.filter((rule) => rule.startsWith('scorm/'))).toEqual([]);
    });

    it("zips a ready topic's files at the root, named after its title and version", async () => {
      const build = await builds.create(topicId);

      const { filename, stream } = await builds.download(ownerId, build.id);

      expect(filename).toBe('campus-map-v1.zip');
      expect((await zipEntryNames(stream)).sort()).toEqual(['data.js', 'index.html']);
    });

    it('refuses a topic build missing a file its page references', async () => {
      const build = await builds.create(topicId);
      await fs.rm(join(workspaces.buildPathFor(topicId, '1'), 'data.js'));

      await expect(builds.download(ownerId, build.id)).rejects.toMatchObject(new BuildIncomplete(['data.js']));
    });

    it('refuses a topic that failed the QA gate', async () => {
      const outDir = join(workspaces.pathFor(topicId), 'out');
      await fs.rm(outDir, { recursive: true });
      await fs.cp(BAD_TOPIC, outDir, { recursive: true });
      const build = await builds.create(topicId);

      await expect(builds.download(ownerId, build.id)).rejects.toThrow(BuildFailed);
    });

    it('checks a topic output in place with the topic rules', async () => {
      await expect(builds.checkOutput(topicId)).resolves.toMatchObject({ qa: { passed: true } });
    });
  });

  it('refuses to build or check a project whose avenue CDK cannot build, storing no build', async () => {
    createProjectsRepo(db).create({ id: 'no-avenue', ownerId, title: 'Untitled' });
    await workspaces.create('no-avenue', 'scorm');

    await expect(builds.create('no-avenue')).rejects.toThrow('which CDK cannot build');
    await expect(builds.checkOutput('no-avenue')).rejects.toThrow('which CDK cannot build');
    expect(builds.latest('no-avenue')).toBeUndefined();
  });

  describe('failInterrupted', () => {
    it('fails a build left checking and emits build.updated for it', () => {
      const left = buildsRepo.create({ projectId, version: 1, avenue: 'scorm', turnId: 'turn-1' });
      const updates: Event[] = [];
      events.subscribe(projectId, (event) => updates.push(event));

      builds.failInterrupted();

      const failed = { ...left, status: 'failed', error: { code: 'interrupted', message: 'The app closed before this build was checked.', nextStep: 'send_again' } };
      expect(buildsRepo.get(left.id)).toEqual(failed);
      expect(updates).toMatchObject([{ kind: 'build.updated', turnId: 'turn-1' }]);
      expect(updates[0]!.payload).toEqual({ build: failed });
    });
  });

  describe('get', () => {
    it('returns the owner’s build', async () => {
      const build = await builds.create(projectId);

      expect(builds.get(ownerId, build.id)).toEqual(build);
    });

    it('throws BuildNotFound for another owner’s build and for an unknown id', async () => {
      const build = await builds.create(projectId);

      expect(() => builds.get('someone-else', build.id)).toThrow(BuildNotFound);
      expect(() => builds.get(ownerId, 'no-such-build')).toThrow(BuildNotFound);
    });
  });

  describe('download', () => {
    it('zips a ready build with the manifest at the root and every declared file', async () => {
      const build = await builds.create(projectId);

      const { filename, stream } = await builds.download(ownerId, build.id);
      const names = await zipEntryNames(stream);

      expect(filename).toBe('cell-division-practice-v1.zip');
      expect(names).toContain('imsmanifest.xml');
      expect(names).toContain('index.html');
      expect(names).not.toContain('qa.json');
    });

    it('zips a ready build with suggestions the same as one without', async () => {
      const without = await builds.create(projectId);
      const withSuggestions = await builds.create(projectId, { suggestions: SUGGESTIONS });

      expect(withSuggestions.status).toBe('ready');
      expect(await zipEntryNames((await builds.download(ownerId, withSuggestions.id)).stream)).toEqual(
        await zipEntryNames((await builds.download(ownerId, without.id)).stream),
      );
    });

    it('refuses a build that failed', async () => {
      await replaceOutput(BAD_SCORM);
      const build = await builds.create(projectId);

      await expect(builds.download(ownerId, build.id)).rejects.toThrow(BuildFailed);
    });

    it('refuses a build missing a file its manifest declares', async () => {
      const build = await builds.create(projectId);
      await fs.rm(join(workspaces.buildPathFor(projectId, '1'), 'index.html'));

      await expect(builds.download(ownerId, build.id)).rejects.toMatchObject(
        new BuildIncomplete(['index.html']),
      );
    });

    it('refuses a build missing its manifest', async () => {
      const build = await builds.create(projectId);
      await fs.rm(join(workspaces.buildPathFor(projectId, '1'), 'imsmanifest.xml'));

      await expect(builds.download(ownerId, build.id)).rejects.toMatchObject(
        new BuildIncomplete(['imsmanifest.xml']),
      );
    });

    it('treats a declared file outside the build as missing', async () => {
      const build = await builds.create(projectId);
      const manifestPath = join(workspaces.buildPathFor(projectId, '1'), 'imsmanifest.xml');
      const manifest = await fs.readFile(manifestPath, 'utf8');
      await fs.writeFile(manifestPath, manifest.replace('<file href="index.html"/>', '<file href="index.html"/><file href="../2/index.html"/>'));

      await expect(builds.download(ownerId, build.id)).rejects.toMatchObject(
        new BuildIncomplete(['../2/index.html']),
      );
    });

    it('throws BuildNotFound for another owner’s build', async () => {
      const build = await builds.create(projectId);

      await expect(builds.download('someone-else', build.id)).rejects.toThrow(BuildNotFound);
    });
  });

  describe('previewFile', () => {
    it('gives the path of a file in a ready build, including one in a subfolder', async () => {
      const build = await builds.create(projectId);
      const buildDir = workspaces.buildPathFor(projectId, '1');
      await fs.mkdir(join(buildDir, 'css'));
      await fs.writeFile(join(buildDir, 'css', 'site.css'), 'body {}');

      await expect(builds.previewFile(ownerId, build.id, ['index.html'])).resolves.toBe(join(buildDir, 'index.html'));
      await expect(builds.previewFile(ownerId, build.id, ['css', 'site.css'])).resolves.toBe(join(buildDir, 'css', 'site.css'));
    });

    it.each([
      ['the QA report', ['qa.json']],
      ['the QA report in another case', ['QA.JSON']],
      ['a name with a trailing dot', ['index.html.']],
      ['a file that does not exist', ['missing.html']],
      ['a folder', ['css']],
      ['a parent folder', ['..', '..', 'project.json']],
      ['a parent folder inside one segment', ['../../index.html']],
      ['a backslash path', ['..\..\index.html']],
      ['an absolute path', ['C:', 'Windows', 'win.ini']],
    ])('refuses %s', async (_case, path) => {
      const build = await builds.create(projectId);
      await fs.mkdir(join(workspaces.buildPathFor(projectId, '1'), 'css'));

      await expect(builds.previewFile(ownerId, build.id, path)).rejects.toThrow(BuildNotFound);
    });

    it('refuses a file reached through a link out of the build', async () => {
      const build = await builds.create(projectId);
      const outside = join(dataDir, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(join(outside, 'secret.txt'), 'not part of the build');
      await fs.symlink(outside, join(workspaces.buildPathFor(projectId, '1'), 'linked'), 'junction');

      await expect(builds.previewFile(ownerId, build.id, ['linked', 'secret.txt'])).rejects.toThrow(BuildNotFound);
    });

    it('refuses a link to a file outside the build', async (ctx) => {
      const build = await builds.create(projectId);
      const secret = join(dataDir, 'secret.txt');
      await fs.writeFile(secret, 'not part of the build');
      try {
        await fs.symlink(secret, join(workspaces.buildPathFor(projectId, '1'), 'secret.txt'), 'file');
      } catch (err) {
        // Windows allows file symlinks only with Developer Mode or admin rights.
        if ((err as NodeJS.ErrnoException).code === 'EPERM') ctx.skip();
        throw err;
      }

      await expect(builds.previewFile(ownerId, build.id, ['secret.txt'])).rejects.toThrow(BuildNotFound);
    });

    it('refuses a build that is not ready', async () => {
      await replaceOutput(BAD_SCORM);
      const build = await builds.create(projectId);

      await expect(builds.previewFile(ownerId, build.id, ['index.html'])).rejects.toThrow(BuildNotFound);
    });

    it('throws BuildNotFound for another owner’s build and for an unknown id', async () => {
      const build = await builds.create(projectId);

      await expect(builds.previewFile('someone-else', build.id, ['index.html'])).rejects.toThrow(BuildNotFound);
      await expect(builds.previewFile(ownerId, 'no-such-build', ['index.html'])).rejects.toThrow(BuildNotFound);
    });
  });
});

async function zipEntryNames(stream: Readable): Promise<string[]> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);

  const zip = await fromBufferPromise(Buffer.concat(chunks), { lazyEntries: true });
  const names: string[] = [];
  for await (const entry of zip.eachEntry()) names.push(entry.fileName);
  return names;
}

describe('downloadFilename', () => {
  it.each([
    ['Cell division practice', 3, 'cell-division-practice-v3.zip'],
    ['Révision: Unit 1/2', 1, 'revision-unit-1-2-v1.zip'],
    ['  --Mitosis & Meiosis--  ', 2, 'mitosis-meiosis-v2.zip'],
    ['細胞分裂', 1, 'build-v1.zip'],
  ])('names %j version %i as %j', (title, version, expected) => {
    expect(downloadFilename(title, version)).toBe(expected);
  });
});
