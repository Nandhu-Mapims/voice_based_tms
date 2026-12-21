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
    defaultPassword: '',
    lockoutThreshold: 10,
    lockoutMinutes: 15,
    sessionHours: 8,
    adminMfaRequired: false,
  });
  assert.throws(() => loadConfig({ LOGIN_LOCKOUT_THRESHOLD: '1' }), /LOGIN_LOCKOUT_THRESHOLD/);
  assert.throws(() => loadConfig({ SESSION_HOURS: '24' }), /SESSION_HOURS/);
  assert.throws(() => loadConfig({ DEFAULT_PASSWORD: 'short' }), /DEFAULT_PASSWORD/);
  assert.equal(
    loadConfig({ DEFAULT_PASSWORD: 'Welcome-2027' }).accounts.defaultPassword,
    'Welcome-2027',
  );
  // Admin two-step sign-in is on by default in production.
  const production = loadConfig({
    NODE_ENV: 'production',
    MONGO_URI: 'mongodb://mongo/voice_tickets',
  });
  assert.equal(production.accounts.adminMfaRequired, true);
});

test('speech settings have defaults and accept a decimal cost', () => {
  const { sarvam } = loadConfig({ SARVAM_COST_PER_MINUTE_INR: '0.45' });
  assert.equal(sarvam.model, 'saaras:v4');
  assert.equal(sarvam.maxAttempts, 3);
  assert.equal(sarvam.costPerMinute, 0.45);
  assert.throws(() => loadConfig({ SARVAM_COST_PER_MINUTE_INR: 'free' }), /COST_PER_MINUTE/);
});

test('the Sarvam address can only be moved to HTTPS, or localhost outside production', () => {
  assert.equal(loadConfig({}).sarvam.url, 'https://api.sarvam.ai/speech-to-text');
  assert.equal(
    loadConfig({ SARVAM_URL: 'http://localhost:9000/stt' }).sarvam.url,
    'http://localhost:9000/stt',
  );
  assert.throws(() => loadConfig({ SARVAM_URL: 'http://example.org/stt' }), /SARVAM_URL/);
  assert.throws(
    () =>
      loadConfig({
        NODE_ENV: 'production',
        MONGO_URI: 'mongodb://db/app',
        SARVAM_URL: 'http://localhost:9000',
      }),
    /SARVAM_URL/,
  );
});

test('WATI needs URL and token together, HTTPS, and a long webhook token', () => {
  const config = loadConfig({});
  assert.equal(config.wati.apiUrl, '');
  assert.equal(config.wati.maxAttempts, 5);
  assert.throws(() => loadConfig({ WATI_API_URL: 'https://live.wati.example' }), /together/);
  assert.throws(
    () => loadConfig({ WATI_API_URL: 'http://live.wati.example', WATI_API_TOKEN: 't' }),
    /WATI_API_URL/,
  );
  assert.throws(() => loadConfig({ WATI_WEBHOOK_TOKEN: 'short' }), /at least 32/);
  const set = loadConfig({
    WATI_API_URL: 'https://live.wati.example/123/',
    WATI_API_TOKEN: 'token',
    WATI_WEBHOOK_TOKEN: 'w'.repeat(32),
    APP_PUBLIC_URL: 'https://helpdesk.example/',
  });
  assert.equal(set.wati.apiUrl, 'https://live.wati.example/123');
  assert.equal(set.publicAppUrl, 'https://helpdesk.example');
});
