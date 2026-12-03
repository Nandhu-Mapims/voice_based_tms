import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, describeMongoUri, loadConfig } from '../src/config.js';

const secret = 'x'.repeat(40);

test('development defaults work without a .env file', () => {
  const config = loadConfig({});
  assert.equal(config.port, 2005);
  assert.equal(config.mongo.uri, 'mongodb://localhost:27017/voice_tickets');
  assert.equal(config.mongo.autoIndex, true);
  assert.equal(config.trustProxy, false);
  assert.deepEqual(config.clientOrigins, []);
});

test('production requires MONGO_URI and disables automatic index builds', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /MONGO_URI is required/);
  const config = loadConfig({ NODE_ENV: 'production', MONGO_URI: 'mongodb://db/app' });
  assert.equal(config.mongo.autoIndex, false);
});

test('the API refuses a missing, short or example JWT secret', () => {
  assert.throws(() => loadConfig({}, { requireJwtSecret: true }), /at least 32/);
  assert.throws(
    () => loadConfig({ JWT_SECRET: 'short' }, { requireJwtSecret: true }),
    /at least 32/,
  );
  assert.throws(
    () =>
      loadConfig({ JWT_SECRET: 'replace-with-a-long-random-secret' }, { requireJwtSecret: true }),
    /example value/,
  );
  assert.equal(loadConfig({ JWT_SECRET: secret }, { requireJwtSecret: true }).jwtSecret, secret);
});

test('reports every problem at once', () => {
  try {
    loadConfig({ PORT: 'abc', LOG_LEVEL: 'loud', TRUST_PROXY: 'true' });
    assert.fail('expected a ConfigError');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.equal(error.problems.length, 3);
  }
});

test('parses CLIENT_ORIGIN as a list of exact origins', () => {
  const config = loadConfig({
    CLIENT_ORIGIN: 'http://localhost:5173, https://tickets.example.org',
  });
  assert.deepEqual(config.clientOrigins, ['http://localhost:5173', 'https://tickets.example.org']);
  assert.throws(
    () => loadConfig({ CLIENT_ORIGIN: 'https://tickets.example.org/' }),
    /must be an origin/,
  );
});

test('TRUST_PROXY accepts a hop count', () => {
  assert.equal(loadConfig({ TRUST_PROXY: '1' }).trustProxy, 1);
});

test('describeMongoUri hides credentials', () => {
  assert.equal(
    describeMongoUri('mongodb://user:secret@mongo:27017/voice_tickets?authSource=admin'),
    'mongodb://mongo:27017/voice_tickets',
  );
});

test('account settings have safe defaults and reject a lockout threshold below 3', () => {
  const config = loadConfig({});
  assert.deepEqual(config.accounts, {
    accessCodeTtlHours: 72,
    lockoutThreshold: 10,
    lockoutMinutes: 15,
  });
  assert.throws(() => loadConfig({ LOGIN_LOCKOUT_THRESHOLD: '1' }), /LOGIN_LOCKOUT_THRESHOLD/);
});
