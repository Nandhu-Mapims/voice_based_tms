import mongoose from 'mongoose';
import { ConfigError, loadConfig, loadEnvFile } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';
import { createApp } from './app.js';
import { connectDatabase } from './db.js';

loadEnvFile();
let config;
try {
  config = loadConfig(process.env, { requireJwtSecret: true });
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}

const logger = createLogger({ level: config.logLevel, service: 'server' });
await connectDatabase(config, logger);
const server = createApp({ config, logger }).listen(config.port, () =>
  logger.info({ port: config.port, env: config.nodeEnv }, 'Ticket API ready'),
);

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'Shutting down');
  setTimeout(() => process.exit(1), 10000).unref();
  server.close();
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
