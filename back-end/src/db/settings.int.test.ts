import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from './index.js';
import { createSettingsRepo } from './settings.js';
import { createUsersRepo } from './users.js';

describe('settings repo', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'cdk-settings-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('has no settings for an instructor before their first change', () => {
    const db = openDb(':memory:');
    const user = createUsersRepo(db).ensureLocalUser();

    expect(createSettingsRepo(db).get(user.id)).toBeUndefined();
  });

  it('replaces the stored settings on each change', () => {
    const db = openDb(':memory:');
    const user = createUsersRepo(db).ensureLocalUser();
    const settings = createSettingsRepo(db);

    settings.set({ userId: user.id, model: 'opus', effort: 'high' });
    settings.set({ userId: user.id, model: null, effort: null });

    expect(settings.get(user.id)).toEqual({ userId: user.id, model: null, effort: null });
  });

  it('keeps the settings when the database is opened again', () => {
    const path = join(dir, 'cdk.db');
    const first = openDb(path);
    const user = createUsersRepo(first).ensureLocalUser();
    createSettingsRepo(first).set({ userId: user.id, model: 'opus', effort: 'xhigh' });
    first.$client.close();

    const reopened = openDb(path);
    try {
      expect(createSettingsRepo(reopened).get(user.id)).toEqual({ userId: user.id, model: 'opus', effort: 'xhigh' });
    } finally {
      reopened.$client.close();
    }
  });
});
