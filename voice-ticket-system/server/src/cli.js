import mongoose from 'mongoose';
import { ConfigError, describeMongoUri, loadConfig, loadEnvFile } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';

/** Shared runner for maintenance scripts: config, logger, one MongoDB connection, exit code. */
export async function runScript(name, task) {
  loadEnvFile();
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  const logger = createLogger({ level: config.logLevel, service: name });
  try {
    // Scripts never build indexes implicitly; migrations own them.
    await mongoose.connect(config.mongo.uri, { autoIndex: false, serverSelectionTimeoutMS: 10000 });
    logger.info({ target: describeMongoUri(config.mongo.uri) }, 'Connected');
    await task({ config, logger, db: mongoose.connection.db });
    await mongoose.disconnect();
  } catch (error) {
    logger.error({ err: error }, `${name} failed`);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  }
}
