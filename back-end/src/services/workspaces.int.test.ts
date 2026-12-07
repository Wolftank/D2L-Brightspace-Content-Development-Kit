import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceMissing } from '../errors.js';
import {
  BuildVersionExists,
  LOCK_RETRY_ATTEMPTS,
  createWorkspaceService,
  type WorkspaceService,
} from './workspaces.js';


type CpFn = typeof import('node:fs/promises').cp;
type RenameFn = typeof import('node:fs/promises').rename;

// `node:fs/promises`'s namespace can't be spied on directly in ESM ("Cannot
// redefine property"), so the mock factory below routes `cp` and `rename`
// through these swappable boxes, which tests point at a fake implementation
// and restore afterwards.
const cpControl = vi.hoisted(() => ({ impl: undefined as unknown as CpFn, original: undefined as unknown as CpFn }));
const renameControl = vi.hoisted(() => ({ impl: undefined as unknown as RenameFn, original: undefined as unknown as RenameFn }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  cpControl.original = actual.cp;
  cpControl.impl = actual.cp;
  renameControl.original = actual.rename;
  renameControl.impl = actual.rename;
  return {
    ...actual,
    cp: ((...args) => cpControl.impl(...args)) as CpFn,
    rename: ((...args) => renameControl.impl(...args)) as RenameFn,
  };
});

describe('workspace service', () => {
  let dataDir: string;
  let workspaces: WorkspaceService;
  let projectId: string;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(join(tmpdir(), 'cdk-workspaces-'));
    workspaces = createWorkspaceService({ dataDir });
    projectId = 'proj-1';
  });

  afterEach(async () => {
    cpControl.impl = cpControl.original;
    renameControl.impl = renameControl.original;
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('resolves the workspace path under the data dir', () => {
    expect(workspaces.pathFor(projectId)).toBe(join(dataDir, 'projects', projectId, 'workspace'));
  });

  describe('create', () => {
    it('provisions files/, out/ with the SCORM starter, and a sibling builds/ dir, and nothing else', async () => {
      await workspaces.create(projectId, 'scorm');
      const workspaceDir = workspaces.pathFor(projectId);

      expect((await fs.stat(join(workspaceDir, 'files'))).isDirectory()).toBe(true);
      expect(await fs.readdir(join(workspaceDir, 'files'))).toEqual([]);

      const outFiles = await fs.readdir(join(workspaceDir, 'out'));
      expect(outFiles).toContain('imsmanifest.xml');
      expect(outFiles).toContain('index.html');

      expect((await fs.readdir(workspaceDir)).sort()).toEqual(['files', 'out']);

      const projectDir = join(dataDir, 'projects', projectId);
      expect((await fs.stat(join(projectDir, 'builds'))).isDirectory()).toBe(true);
      expect(await fs.readdir(join(projectDir, 'builds'))).toEqual([]);
    });

    it('never writes agent-specific files', async () => {
      await workspaces.create(projectId, 'scorm');
      const workspaceDir = workspaces.pathFor(projectId);

      await expect(fs.access(join(workspaceDir, 'CLAUDE.md'))).rejects.toThrow();
      await expect(fs.access(join(workspaceDir, '.claude'))).rejects.toThrow();
    });

    it('retries a copy past a transient Windows lock, then succeeds', async () => {
      const realCp = cpControl.original;
      let calls = 0;
      cpControl.impl = (...args) => {
        calls++;
        if (calls === 1) {
          const err = new Error('locked') as NodeJS.ErrnoException;
          err.code = 'EBUSY';
          throw err;
        }
        return realCp(...args);
      };

      await expect(workspaces.create(projectId, 'scorm')).resolves.toBeUndefined();
      expect(calls).toBeGreaterThan(1);
    });

    it('propagates the error once retries are exhausted', async () => {
      let calls = 0;
      cpControl.impl = () => {
        calls++;
        const err = new Error('locked') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      };

      await expect(workspaces.create(projectId, 'scorm')).rejects.toMatchObject({ code: 'EBUSY' });
      expect(calls).toBe(LOCK_RETRY_ATTEMPTS);
    });

    it('does not retry, and propagates immediately, for a non-lock error', async () => {
      let calls = 0;
      cpControl.impl = () => {
        calls++;
        const err = new Error('nope') as NodeJS.ErrnoException;
        err.code = 'ENOSPC';
        throw err;
      };

      await expect(workspaces.create(projectId, 'scorm')).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(calls).toBe(1);
    });
  });

  describe('remove', () => {
    it('removes the workspace and builds, and does nothing for a project with no directory', async () => {
      await workspaces.create(projectId, 'scorm');
      await workspaces.copyOutput(projectId, '1');

      await workspaces.remove(projectId);

      await expect(fs.access(join(dataDir, 'projects', projectId))).rejects.toThrow();
      await expect(workspaces.remove(projectId)).resolves.toBeUndefined();
    });
  });

  describe('projectIds', () => {
    it('lists each project directory and leaves out files', async () => {
      await workspaces.create('proj-1', 'scorm');
      await workspaces.create('proj-2', null);
      await fs.writeFile(join(dataDir, 'projects', 'stray.txt'), 'not a project');

      expect((await workspaces.projectIds()).sort()).toEqual(['proj-1', 'proj-2']);
    });

    it('is empty before any project exists', async () => {
      expect(await workspaces.projectIds()).toEqual([]);
    });
  });

  describe('locate', () => {
    it('returns the workspace path once it is provisioned', async () => {
      await workspaces.create(projectId, 'scorm');
      await expect(workspaces.locate(projectId)).resolves.toBe(workspaces.pathFor(projectId));
    });

    it('throws WorkspaceMissing when create() has not run', async () => {
      await expect(workspaces.locate(projectId)).rejects.toThrow(WorkspaceMissing);
    });
  });

  describe('hashOutput', () => {
    it('throws WorkspaceMissing when create() has not run', async () => {
      await expect(workspaces.hashOutput(projectId)).rejects.toThrow(WorkspaceMissing);
    });

    it('is stable across calls when out/ is unchanged', async () => {
      await workspaces.create(projectId, 'scorm');
      const first = await workspaces.hashOutput(projectId);
      const second = await workspaces.hashOutput(projectId);
      expect(second).toBe(first);
    });

    it('changes when a file under out/ is edited', async () => {
      await workspaces.create(projectId, 'scorm');
      const outDir = join(workspaces.pathFor(projectId), 'out');
      const before = await workspaces.hashOutput(projectId);

      const target = join(outDir, 'index.html');
      await fs.writeFile(target, (await fs.readFile(target, 'utf8')) + '\n<!-- edited -->');

      expect(await workspaces.hashOutput(projectId)).not.toBe(before);
    });

    it('changes when a file is added under out/', async () => {
      await workspaces.create(projectId, 'scorm');
      const outDir = join(workspaces.pathFor(projectId), 'out');
      const before = await workspaces.hashOutput(projectId);

      await fs.writeFile(join(outDir, 'extra.txt'), 'new file');

      expect(await workspaces.hashOutput(projectId)).not.toBe(before);
    });

    it('changes when a file is deleted under out/', async () => {
      await workspaces.create(projectId, 'scorm');
      const outDir = join(workspaces.pathFor(projectId), 'out');
      const before = await workspaces.hashOutput(projectId);

      await fs.rm(join(outDir, 'index.html'));

      expect(await workspaces.hashOutput(projectId)).not.toBe(before);
    });

    it('changes when a file under out/ is renamed', async () => {
      await workspaces.create(projectId, 'scorm');
      const outDir = join(workspaces.pathFor(projectId), 'out');
      const before = await workspaces.hashOutput(projectId);

      await fs.rename(join(outDir, 'index.html'), join(outDir, 'renamed.html'));

      expect(await workspaces.hashOutput(projectId)).not.toBe(before);
    });
  });

  describe('copyOutput', () => {
    it('throws WorkspaceMissing when create() has not run', async () => {
      await expect(workspaces.copyOutput(projectId, '1')).rejects.toThrow(WorkspaceMissing);
    });

    it('copies out/ into builds/<version>/, containing only the generated output', async () => {
      await workspaces.create(projectId, 'scorm');
      const dest = await workspaces.copyOutput(projectId, '1');

      expect(dest).toBe(join(dataDir, 'projects', projectId, 'builds', '1'));
      const copied = (await fs.readdir(dest)).sort();
      const outFiles = (await fs.readdir(join(workspaces.pathFor(projectId), 'out'))).sort();
      expect(copied).toEqual(outFiles);
      expect(copied).not.toContain('files');
    });

    it('is unaffected by later edits to the workspace', async () => {
      await workspaces.create(projectId, 'scorm');
      const dest = await workspaces.copyOutput(projectId, '1');
      const originalContent = await fs.readFile(join(dest, 'index.html'), 'utf8');

      const outDir = join(workspaces.pathFor(projectId), 'out');
      await fs.writeFile(join(outDir, 'index.html'), 'changed after the build was copied');

      expect(await fs.readFile(join(dest, 'index.html'), 'utf8')).toBe(originalContent);
    });

    it('refuses to overwrite an existing build version', async () => {
      await workspaces.create(projectId, 'scorm');
      await workspaces.copyOutput(projectId, '1');

      await expect(workspaces.copyOutput(projectId, '1')).rejects.toThrow(BuildVersionExists);
    });
  });

  describe('restoreOutput', () => {
    const outDir = () => join(workspaces.pathFor(projectId), 'out');
    const outFile = (name: string) => join(outDir(), name);

    /** A project whose build 1 holds `notes.txt` as "built" and a QA report, with `out/` changed since. */
    async function builtThenChanged(): Promise<void> {
      await workspaces.create(projectId, 'scorm');
      await fs.writeFile(outFile('notes.txt'), 'built');
      const buildDir = await workspaces.copyOutput(projectId, '1');
      await fs.writeFile(join(buildDir, 'qa.json'), '{}');
      await fs.writeFile(outFile('notes.txt'), 'changed');
      await fs.writeFile(outFile('draft.txt'), 'not built');
    }

    function failure(code: string): NodeJS.ErrnoException {
      return Object.assign(new Error(code), { code });
    }

    it("replaces out/ with the build's files, without its QA report, and leaves no scratch directory", async () => {
      await builtThenChanged();

      await workspaces.restoreOutput(projectId, '1');

      expect(await fs.readFile(outFile('notes.txt'), 'utf8')).toBe('built');
      const restored = await fs.readdir(outDir());
      expect(restored).toContain('imsmanifest.xml');
      expect(restored).not.toContain('draft.txt');
      expect(restored).not.toContain('qa.json');
      expect((await fs.readdir(join(dataDir, 'projects', projectId))).sort()).toEqual(['builds', 'workspace']);
    });

    it('leaves out/ as it was when the copy fails partway', async () => {
      await builtThenChanged();
      const realCp = cpControl.original;
      cpControl.impl = async (source, destination, options) => {
        await realCp(source, destination, { ...options, filter: (path) => !path.endsWith('notes.txt') });
        throw failure('ENOSPC');
      };

      await expect(workspaces.restoreOutput(projectId, '1')).rejects.toMatchObject({ code: 'ENOSPC' });

      expect(await fs.readFile(outFile('notes.txt'), 'utf8')).toBe('changed');
      expect(await fs.readFile(outFile('draft.txt'), 'utf8')).toBe('not built');
    });

    it('puts the output back when the restored files cannot be swapped in', async () => {
      await builtThenChanged();
      const realRename = renameControl.original;
      renameControl.impl = async (from, to) => {
        if (String(from).endsWith('restored')) throw failure('EIO');
        await realRename(from, to);
      };

      await expect(workspaces.restoreOutput(projectId, '1')).rejects.toMatchObject({ code: 'EIO' });

      expect(await fs.readFile(outFile('notes.txt'), 'utf8')).toBe('changed');
      expect(await fs.readFile(outFile('draft.txt'), 'utf8')).toBe('not built');
    });
  });
});
