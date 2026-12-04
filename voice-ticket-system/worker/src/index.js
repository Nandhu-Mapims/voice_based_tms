// Background worker process. Run exactly one. It
// - turns the ticket notification outbox into alerts (the API does this straight after a save;
//   the worker catches anything that was missed)
// - sends WhatsApp messages through WATI with retries, and reconciles unknown outcomes
// - runs the timed SLA jobs (warning, escalation, approved auto-close)
// - deletes transcription logs and notifications older than the retention settings (hourly)
// Ticket submission never waits for any of this.
import mongoose from 'mongoose';
import { ConfigError, describeMongoUri, loadConfig, loadEnvFile } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';
import { ticketHooks } from '../../server/src/models.js';
import { dispatchPending, dispatchSoon } from '../../server/src/notifications/dispatch.js';
import { reconcileWhatsapp, sendPending } from '../../server/src/notifications/delivery.js';
import { runSlaSweep } from '../../server/src/sla/jobs.js';
import { applyRetention } from '../../server/src/settings/retention.js';

const NOTIFY_EVERY_MS = 15 * 1000;
const SLA_EVERY_MS = 60 * 1000;
const RETENTION_EVERY_MS = 60 * 60 * 1000;

loadEnvFile();
let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}

const logger = createLogger({ level: config.logLevel, service: 'worker' });
await mongoose.connect(config.mongo.uri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
logger.info(
  {
    target: describeMongoUri(config.mongo.uri),
    whatsapp: Boolean(config.wati.apiUrl && config.wati.token),
  },
  'Worker started',
);
// Tickets the SLA sweep changes get their alerts at once.
ticketHooks.afterSave = (ticketId) => dispatchSoon(ticketId, { config, logger });

let stopping = false;
const running = new Set();

/** Runs a job every `ms`, never two runs of the same job at once. */
function every(ms, name, job) {
  let busy = false;
  const run = async () => {
    if (stopping || busy) return;
    busy = true;
    const task = job()
      .catch((error) => logger.error({ err: error, alert: name }, `${name} job failed`))
      .finally(() => {
        busy = false;
        running.delete(task);
      });
    running.add(task);
    await task;
  };
  run();
  return setInterval(run, ms);
}

const timers = [
  every(NOTIFY_EVERY_MS, 'notifications', async () => {
    await dispatchPending({ config });
    await reconcileWhatsapp({ config });
    await sendPending({ config, logger });
  }),
  every(SLA_EVERY_MS, 'sla', () => runSlaSweep({ logger })),
  every(RETENTION_EVERY_MS, 'retention', async () => {
    const deleted = await applyRetention();
    if (deleted.transcriptionLogs || deleted.notifications)
      logger.info({ deleted }, 'Old records deleted (retention settings)');
  }),
];

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  timers.forEach(clearInterval);
  logger.info({ signal }, 'Worker shutting down');
  setTimeout(() => process.exit(1), 10000).unref();
  await Promise.all(running);
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
