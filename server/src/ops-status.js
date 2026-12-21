// Prints the queue status (outbox, WhatsApp queue, worker heartbeat) as JSON, for operations on
// the server: `npm run ops-status`. Exit code 2 when something needs attention.
import { runScript } from './cli.js';
import { queueStatus } from './ops/status.js';

await runScript('ops-status', async () => {
  const status = await queueStatus();
  console.log(JSON.stringify(status, null, 2));
  if (!status.ok) process.exitCode = 2;
});
