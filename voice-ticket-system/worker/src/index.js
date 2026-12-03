// Background worker process. Phase 7 adds the notification outbox, delivery tracking and SLA
// reminders here, so that ticket submission never waits on a messaging provider.
import mongoose from 'mongoose';
import { ConfigError, describeMongoUri, loadConfig, loadEnvFile } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';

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
  { target: describeMongoUri(config.mongo.uri) },
  'Worker started; no jobs registered yet',
);

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'Worker shutting down');
  setTimeout(() => process.exit(1), 10000).unref();
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
