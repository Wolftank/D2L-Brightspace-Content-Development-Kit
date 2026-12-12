import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { BuildableAvenue } from '@cdk/contract';
import { WorkspaceMissing } from '../errors.js';
import { AVENUE_SKILL, KIT_DIR } from '../kit.js';
import { log } from '../log.js';

/** The QA report's file in a build version's directory, beside the files copied from `out/`. */
export const QA_REPORT_FILE = 'qa.json';

// Windows can hold a file open for a moment (the preview server, antivirus)
// right after it was written. Three attempts, 100ms apart, clears that
// without masking a real failure.
export const LOCK_RETRY_ATTEMPTS = 3;
const LOCK_RETRY_DELAY_MS = 100;

export interface WorkspaceServiceDeps {
  /** Where projects live on disk; `Config.dataDir`. */
  dataDir: string;
  /** The kit's root directory. Defaults to `back-end/kit`. */
  kitDir?: string;
}

export interface WorkspaceService {
  /** The project's workspace directory: `<dataDir>/projects/<projectId>/workspace`. */
  pathFor(projectId: string): string;

  /** The project's workspace directory, after checking it is provisioned. Throws `WorkspaceMissing` otherwise. */
  locate(projectId: string): Promise<string>;

  /** A build version's directory: `<dataDir>/projects/<projectId>/builds/<version>`. */
  buildPathFor(projectId: string, version: string): string;

  /**
   * Provisions a fresh workspace: an empty `files/` for instructor uploads,
   * the avenue's starter copied into `out/`, and the sibling `builds/` directory.
   * With no avenue, `out/` is empty. Writes nothing agent-specific.
   */
  create(projectId: string, avenue: BuildableAvenue | null): Promise<void>;

  /** Replaces `out/` with the avenue's starter. */
  startOutput(projectId: string, avenue: BuildableAvenue): Promise<void>;

  /** Removes the project's directory, its workspace and builds included. */
  remove(projectId: string): Promise<void>;

  /** The id of every project with a directory under `<dataDir>/projects`. */
  projectIds(): Promise<string[]>;

  /**
   * A content hash over the sorted relative paths and contents of `out/`.
   * Stable across runs when `out/` is unchanged; changes on any add, edit,
   * delete, or rename under it. Never affected by file mtimes.
   */
  hashOutput(projectId: string): Promise<string>;

  /** What `hashOutput` gives for an `out/` holding only the avenue's starter. */
  starterHash(avenue: BuildableAvenue): Promise<string>;

  /**
   * Copies `out/` into `builds/<version>/` and returns that path. Refuses to
   * overwrite an existing build version.
   */
  copyOutput(projectId: string, version: string): Promise<string>;

  /**
   * Replaces `out/` with the files `copyOutput` put in `builds/<version>/`.
   * The files are copied into the project's `restore/` directory and swapped
   * in from there, so a failure leaves `out/` as it was.
   */
  restoreOutput(projectId: string, version: string): Promise<void>;
}

/** `copyOutput` was asked to create a build version that already exists on disk. */
export class BuildVersionExists extends Error {
  constructor(public readonly version: string) {
    super(`Build version "${version}" already exists`);
    this.name = 'BuildVersionExists';
  }
}

export function createWorkspaceService(deps: WorkspaceServiceDeps): WorkspaceService {
  const kitDir = deps.kitDir ?? KIT_DIR;

  function projectDir(projectId: string): string {
    return join(deps.dataDir, 'projects', projectId);
  }

  function pathFor(projectId: string): string {
    return join(projectDir(projectId), 'workspace');
  }

  function buildsDir(projectId: string): string {
    return join(projectDir(projectId), 'builds');
  }

  function buildPathFor(projectId: string, version: string): string {
    return join(buildsDir(projectId), version);
  }

  async function locate(projectId: string): Promise<string> {
    const workspaceDir = pathFor(projectId);
    if (!(await pathExists(join(workspaceDir, 'out')))) {
      throw new WorkspaceMissing(`No workspace provisioned for project "${projectId}"`);
    }
    return workspaceDir;
  }

  function starterDir(avenue: BuildableAvenue): string {
    return join(kitDir, 'skills', AVENUE_SKILL[avenue], 'assets', 'starter');
  }

  async function create(projectId: string, avenue: BuildableAvenue | null): Promise<void> {
    const workspaceDir = pathFor(projectId);
    const outDir = join(workspaceDir, 'out');
    await fs.mkdir(join(workspaceDir, 'files'), { recursive: true });
    if (avenue) {
      await copyWithRetry(starterDir(avenue), outDir);
    } else {
      await fs.mkdir(outDir, { recursive: true });
    }
    await fs.mkdir(buildsDir(projectId), { recursive: true });
  }

  async function startOutput(projectId: string, avenue: BuildableAvenue): Promise<void> {
    const outDir = join(await locate(projectId), 'out');
    await removeWithRetry(outDir);
    await copyWithRetry(starterDir(avenue), outDir);
  }

  async function remove(projectId: string): Promise<void> {
    await removeWithRetry(projectDir(projectId));
  }

  async function projectIds(): Promise<string[]> {
    try {
      const entries = await fs.readdir(join(deps.dataDir, 'projects'), { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  async function hashOutput(projectId: string): Promise<string> {
    return hashDir(join(await locate(projectId), 'out'));
  }

  async function copyOutput(projectId: string, version: string): Promise<string> {
    const workspaceDir = await locate(projectId);
    const dest = buildPathFor(projectId, version);
    if (await pathExists(dest)) {
      throw new BuildVersionExists(version);
    }
    await copyWithRetry(join(workspaceDir, 'out'), dest);
    return dest;
  }

  async function restoreOutput(projectId: string, version: string): Promise<void> {
    const outDir = join(await locate(projectId), 'out');
    const buildDir = buildPathFor(projectId, version);
    const scratchDir = join(projectDir(projectId), 'restore');
    const restoredDir = join(scratchDir, 'restored');
    const replacedDir = join(scratchDir, 'replaced');

    await removeWithRetry(scratchDir);
    await copyWithRetry(buildDir, restoredDir, (source) => relative(buildDir, source) !== QA_REPORT_FILE);
    await renameWithRetry(outDir, replacedDir);
    try {
      await renameWithRetry(restoredDir, outDir);
    } catch (err) {
      await renameWithRetry(replacedDir, outDir);
      throw err;
    }
    // The swap is done, so a scratch directory that can't be removed waits for the next restore.
    await removeWithRetry(scratchDir).catch((err: unknown) => {
      log.warn({ projectId, err }, 'The restore scratch directory could not be removed');
    });
  }

  return {
    pathFor,
    locate,
    buildPathFor,
    create,
    startOutput,
    remove,
    projectIds,
    hashOutput,
    starterHash: (avenue) => hashDir(starterDir(avenue)),
    copyOutput,
    restoreOutput,
  };
}

/** A content hash over the sorted relative paths and contents of `dir`. */
async function hashDir(dir: string): Promise<string> {
  const relPaths = (await collectRelativePaths(dir)).sort();

  const hash = createHash('sha256');
  for (const rel of relPaths) {
    hash.update(rel);
    hash.update('\0');
    hash.update(await fs.readFile(join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** Removes `path` and everything under it, retrying past transient Windows locks. */
async function removeWithRetry(path: string): Promise<void> {
  await fs.rm(path, {
    recursive: true,
    force: true,
    maxRetries: LOCK_RETRY_ATTEMPTS - 1,
    retryDelay: LOCK_RETRY_DELAY_MS,
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}

/** Relative, `/`-joined paths of every file under `dir`, in no particular order. */
async function collectRelativePaths(dir: string, prefix = ''): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await collectRelativePaths(join(dir, entry.name), rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

/** Copies `src` to `dest`, or only the paths `filter` accepts, retrying past transient Windows EBUSY/EPERM locks. */
async function copyWithRetry(src: string, dest: string, filter?: (source: string) => boolean): Promise<void> {
  await retryPastLocks(() => fs.cp(src, dest, { recursive: true, filter }));
}

/** Renames `from` to `to`, retrying past transient Windows EBUSY/EPERM locks. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  await retryPastLocks(() => fs.rename(from, to));
}

/** Runs `work` up to `LOCK_RETRY_ATTEMPTS` times while it fails with EBUSY or EPERM. */
async function retryPastLocks(work: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await work();
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= LOCK_RETRY_ATTEMPTS || (code !== 'EBUSY' && code !== 'EPERM')) throw err;
      await delay(LOCK_RETRY_DELAY_MS);
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
