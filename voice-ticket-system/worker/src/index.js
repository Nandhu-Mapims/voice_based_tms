// Background worker process. It runs the timed SLA jobs (escalation, approved auto-close); Phase 7
// adds the notification outbox and delivery tracking here, so that ticket submission never waits
// on a messaging provider.
import mongoose from 'mongoose';
import { ConfigError, describeMongoUri, loadConfig, loadEnvFile } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';
import { runSlaSweep } from '../../server/src/sla/jobs.js';

const SWEEP_EVERY_MS = 60 * 1000;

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
logger.info({ target: describeMongoUri(config.mongo.uri) }, 'Worker started');

let stopping = false;
let running = null;
async function sweep() {
  if (stopping) return;
  running = runSlaSweep({ logger })
    .catch((error) => logger.error({ err: error, alert: 'sla' }, 'SLA sweep failed'))
    .finally(() => {
      running = null;
    });
  await running;
}
const timer = setInterval(sweep, SWEEP_EVERY_MS);
sweep();

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  logger.info({ signal }, 'Worker shutting down');
  setTimeout(() => process.exit(1), 10000).unref();
  await running;
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
