// Starts the real API against a fresh MongoDB database for integration tests.
import { once } from 'node:events';
import mongoose from 'mongoose';
import { loadConfig } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/migrations.js';
import { Employee, Setting } from '../src/models.js';
import { hashPassword } from '../src/passwords.js';

export const TEST_MONGO_URI = process.env.TEST_MONGO_URI;
export const skipWithoutMongo = TEST_MONGO_URI ? false : 'set TEST_MONGO_URI to run database tests';

/**
 * @param {{ env?: Record<string, string>, speechClient?: { transcribe: Function },
 *   routingMode?: 'SUGGEST'|'AUTO', routingClassifier?: object }} options
 *   Extra settings (e.g. a lower lockout threshold), a stand-in for the Sarvam client, the
 *   routing mode to start in (the product default is SUGGEST) and a routing classifier.
 */
export async function startTestApi({
  env = {},
  speechClient,
  routingMode,
  routingClassifier,
} = {}) {
  const dbName = `vts_test_${process.pid}_${Date.now()}`;
  await mongoose.connect(TEST_MONGO_URI, {
    dbName,
    autoIndex: false,
    serverSelectionTimeoutMS: 5000,
  });
  await runMigrations(mongoose.connection.db);
  if (routingMode) await Setting.create({ _id: 'routing.settings', value: { mode: routingMode } });

  const config = loadConfig(
    { NODE_ENV: 'test', JWT_SECRET: 'integration-secret-'.padEnd(48, 'x'), ...env },
    { requireJwtSecret: true },
  );
  const app = createApp({
    config,
    logger: createLogger({ level: 'silent', service: 'test' }),
    speechClient,
    routingClassifier,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function call(method, path, { token, body, form, raw, jsonText } = {}) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    let payload;
    if (form) payload = form;
    else if (jsonText !== undefined) {
      // A body sent as JSON exactly as given, for malformed-input tests.
      headers['Content-Type'] = 'application/json';
      payload = jsonText;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${base}${path}`, { method, headers, body: payload });
    if (raw) return { status: response.status, headers: response.headers, data: response };
    const type = response.headers.get('content-type') || '';
    const data = type.includes('json') ? await response.json() : await response.text();
    return { status: response.status, data };
  }

  async function createAccount({
    employeeId,
    name,
    role = 'EMPLOYEE',
    password = 'integration-pass-1234',
    department,
  }) {
    return Employee.create({
      employeeId,
      name,
      role,
      department,
      passwordHash: password ? await hashPassword(password) : undefined,
    });
  }

  async function login(employeeId, password = 'integration-pass-1234') {
    const result = await call('POST', '/auth/login', { body: { employeeId, password } });
    return result.status === 200 ? result.data.token : null;
  }

  async function close() {
    server.close();
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }

  return { app, call, createAccount, login, close };
}

/** Uploads CSV text as an employee import. */
export function csvForm(text, fileName = 'hr.csv') {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/csv' }), fileName);
  return form;
}
