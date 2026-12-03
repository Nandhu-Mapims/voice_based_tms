// Forward-only migration runner. Each file in server/migrations is named NNN-description.js and
// exports `description` and `async up(db, { logger })`. Applied migrations are recorded in
// `schema_migrations`. There is no `down`: roll back by restoring a backup taken before migrating.
// MongoDB here is a standalone server without transactions, so every `up` must be safe to re-run.
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
);
const FILE_PATTERN = /^\d{3}-[a-z0-9-]+\.js$/;
const LOCK_ID = 'migration-lock';

async function listMigrationFiles(dir) {
  const files = (await readdir(dir)).filter((file) => FILE_PATTERN.test(file)).sort();
  return Promise.all(
    files.map(async (file) => {
      const fullPath = path.join(dir, file);
      const checksum = crypto
        .createHash('sha256')
        .update(await readFile(fullPath))
        .digest('hex');
      return { name: file.replace(/\.js$/, ''), fullPath, checksum };
    }),
  );
}

export async function migrationStatus(db, { dir = MIGRATIONS_DIR } = {}) {
  const applied = new Map(
    (await db.collection('schema_migrations').find().toArray()).map((doc) => [doc._id, doc]),
  );
  return (await listMigrationFiles(dir)).map((file) => {
    const record = applied.get(file.name);
    return {
      name: file.name,
      applied: Boolean(record),
      appliedAt: record?.appliedAt,
      // An applied migration whose file changed afterwards is a mistake: add a new migration instead.
      changedSinceApplied: Boolean(record && record.checksum !== file.checksum),
    };
  });
}

export async function runMigrations(db, { dir = MIGRATIONS_DIR, logger } = {}) {
  const locks = db.collection('schema_migrations_lock');
  try {
    await locks.insertOne({ _id: LOCK_ID, host: os.hostname(), pid: process.pid, at: new Date() });
  } catch (error) {
    if (error.code !== 11000) throw error;
    throw new Error(
      'Another migration run holds the lock. If no migration is running, delete the document ' +
        `{ _id: "${LOCK_ID}" } from schema_migrations_lock and retry.`,
      { cause: error },
    );
  }

  const applied = [];
  try {
    const status = await migrationStatus(db, { dir });
    const changed = status.filter((item) => item.changedSinceApplied).map((item) => item.name);
    if (changed.length) logger?.warn({ migrations: changed }, 'Applied migrations changed on disk');

    const files = new Map((await listMigrationFiles(dir)).map((file) => [file.name, file]));
    for (const item of status.filter((entry) => !entry.applied)) {
      const file = files.get(item.name);
      const migration = await import(pathToFileURL(file.fullPath).href);
      if (typeof migration.up !== 'function') throw new Error(`${file.name} does not export up()`);
      logger?.info({ migration: file.name }, 'Applying migration');
      await migration.up(db, { logger });
      await db.collection('schema_migrations').insertOne({
        _id: file.name,
        description: migration.description || '',
        checksum: file.checksum,
        appliedAt: new Date(),
      });
      applied.push(file.name);
    }
  } finally {
    await locks.deleteOne({ _id: LOCK_ID });
  }
  return applied;
}
