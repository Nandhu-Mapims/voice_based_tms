import mongoose from 'mongoose';
import { describeMongoUri } from '@vts/shared/config';

const PING_TIMEOUT_MS = 2000;

export async function connectDatabase(config, logger) {
  const target = describeMongoUri(config.mongo.uri);
  mongoose.connection.on('disconnected', () => logger.warn({ target }, 'MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info({ target }, 'MongoDB reconnected'));
  await mongoose.connect(config.mongo.uri, {
    autoIndex: config.mongo.autoIndex,
    serverSelectionTimeoutMS: 10000,
  });
  logger.info({ target, autoIndex: config.mongo.autoIndex }, 'MongoDB connected');
  return mongoose.connection;
}

/** Readiness: the connection is open and the server answers a ping quickly. */
export async function isDatabaseReady(connection = mongoose.connection) {
  if (connection.readyState !== 1) return false;
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('ping timeout')), PING_TIMEOUT_MS);
    });
    await Promise.race([connection.db.admin().command({ ping: 1 }), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
