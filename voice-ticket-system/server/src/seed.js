// Usage: npm run seed -- <path/to/seed.json>
// Applies departments and categories from a reviewed seed file. Safe to run repeatedly.
import { readFile } from 'node:fs/promises';
import { runScript } from './cli.js';
import { applySeed } from './seeds.js';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run seed -- <path/to/seed.json>');
  process.exit(1);
}

await runScript('seed', async ({ logger }) => {
  const data = JSON.parse(await readFile(file, 'utf8'));
  const summary = await applySeed(data);
  logger.info({ file, ...summary }, 'Seed applied');
});
