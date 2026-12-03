// Usage: npm run migrate            apply pending migrations
//        npm run migrate:status     list applied and pending migrations
import { runScript } from './cli.js';
import { migrationStatus, runMigrations } from './migrations.js';

const command = process.argv[2] || 'up';

await runScript('migrate', async ({ db, logger }) => {
  if (command === 'status') {
    for (const item of await migrationStatus(db)) {
      const state = item.applied ? `applied ${item.appliedAt.toISOString()}` : 'pending';
      console.log(
        `${item.name}  ${state}${item.changedSinceApplied ? '  (file changed since applied)' : ''}`,
      );
    }
    return;
  }
  if (command !== 'up') throw new Error(`Unknown command "${command}"; use "up" or "status"`);
  const applied = await runMigrations(db, { logger });
  logger.info({ applied }, applied.length ? 'Migrations applied' : 'Database already up to date');
});
