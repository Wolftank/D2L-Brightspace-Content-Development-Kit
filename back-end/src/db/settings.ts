import { eq } from 'drizzle-orm';
import type { Db } from './index.js';
import { settings, type StoredSettings } from './schema.js';

export interface SettingsRepo {
  /** The instructor's stored settings, or undefined before their first change. */
  get(userId: string): StoredSettings | undefined;
  /** Stores the instructor's settings, replacing any stored before. */
  set(stored: StoredSettings): void;
}

export function createSettingsRepo(db: Db): SettingsRepo {
  return {
    get(userId) {
      return db.select().from(settings).where(eq(settings.userId, userId)).get();
    },
    set(stored) {
      db.insert(settings)
        .values(stored)
        .onConflictDoUpdate({ target: settings.userId, set: { model: stored.model, effort: stored.effort } })
        .run();
    },
  };
}
