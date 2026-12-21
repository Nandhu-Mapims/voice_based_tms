// HTTP behaviour that needs no database: health, request IDs, authentication, rate limits, errors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { loadConfig } from '@vts/shared/config';
import { createLogger } from '@vts/shared/logger';
import { createApp, redactUrl } from '../src/app.js';

function buildApp(env = {}) {
  const config = loadConfig(
    { NODE_ENV: 'test', JWT_SECRET: 'test-secret-'.padEnd(40, 'x'), ...env },
    { requireJwtSecret: true },
  );
  return createApp({ config, logger: createLogger({ level: 'silent', service: 'test' }) });
}

async function withServer(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test('liveness answers without the database', async () => {
  await withServer(buildApp(), async (base) => {
    const response = await fetch(`${base}/health/live`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  });
});

test('readiness reports 503 when MongoDB is not connected', async () => {
  await withServer(buildApp(), async (base) => {
    const response = await fetch(`${base}/health/ready`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: 'unavailable',
      checks: { mongo: 'unavailable' },
    });
  });
});

test('every response carries a request id; a safe incoming id is reused', async () => {
  await withServer(buildApp(), async (base) => {
    const generated = await fetch(`${base}/health/live`);
    assert.match(generated.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);

    const reused = await fetch(`${base}/health/live`, {
      headers: { 'X-Request-Id': 'proxy-abc.123' },
    });
    assert.equal(reused.headers.get('x-request-id'), 'proxy-abc.123');

    const replaced = await fetch(`${base}/health/live`, {
      headers: { 'X-Request-Id': 'bad id <script>' },
    });
    assert.notEqual(replaced.headers.get('x-request-id'), 'bad id <script>');
  });
});

test('API calls without a valid session are rejected', async () => {
  await withServer(buildApp(), async (base) => {
    for (const [method, path] of [
      ['GET', '/api/tickets'],
      ['POST', '/api/tickets'],
      ['GET', '/api/me'],
      ['GET', '/api/masters'],
      ['POST', '/api/employees'],
      ['PATCH', '/api/tickets/abc/route'],
      ['POST', '/api/transcribe'],
    ]) {
      const response = await fetch(`${base}${path}`, { method });
      assert.equal(response.status, 401, `${method} ${path}`);
    }
    const forged = await fetch(`${base}/api/tickets`, {
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    assert.equal(forged.status, 401);
  });
});

test('security headers are set and the framework is not advertised', async () => {
  await withServer(buildApp(), async (base) => {
    const response = await fetch(`${base}/api/me`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-powered-by'), null);
  });
});

test('CORS allows only configured origins', async () => {
  await withServer(buildApp({ CLIENT_ORIGIN: 'https://tickets.example.org' }), async (base) => {
    const allowed = await fetch(`${base}/api/me`, {
      headers: { Origin: 'https://tickets.example.org' },
    });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://tickets.example.org');
    const other = await fetch(`${base}/api/me`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  });
  await withServer(buildApp(), async (base) => {
    const sameOriginOnly = await fetch(`${base}/api/me`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(sameOriginOnly.headers.get('access-control-allow-origin'), null);
  });
});

test('login validates input and is rate limited per account', async () => {
  await withServer(buildApp({ LOGIN_RATE_LIMIT_PER_ACCOUNT: '3' }), async (base) => {
    const attempt = (body) =>
      fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await attempt({ employeeId: 'E1' })).status);
    assert.deepEqual(statuses, [400, 400, 400, 429]);
    // A different account from the same address still gets through to validation.
    assert.equal((await attempt({ employeeId: 'E2' })).status, 400);
  });
});

test('the general API limit applies per client', async () => {
  await withServer(buildApp({ RATE_LIMIT_MAX: '2' }), async (base) => {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await fetch(`${base}/api/me`)).status);
    assert.deepEqual(statuses, [401, 401, 429]);
  });
});

test('malformed JSON and unknown routes get JSON errors', async () => {
  await withServer(buildApp(), async (base) => {
    const malformed = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    assert.equal(malformed.status, 400);
    const body = await malformed.json();
    assert.equal(body.error, 'Request body is not valid JSON');
    assert.ok(body.requestId);

    const missing = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Not found' });
  });
});

test('the WATI webhook hides behind its token, and the token never reaches the logs', async () => {
  const token = 'w'.repeat(40);
  await withServer(buildApp({ WATI_WEBHOOK_TOKEN: token }), async (base) => {
    const wrong = await fetch(`${base}/api/webhooks/wati/${'x'.repeat(40)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(wrong.status, 404);
  });
  // Without a configured token the webhook does not exist at all.
  await withServer(buildApp(), async (base) => {
    const response = await fetch(`${base}/api/webhooks/wati/${token}`, { method: 'POST' });
    assert.equal(response.status, 404);
  });
  assert.equal(redactUrl(`/api/webhooks/wati/${token}?x=1`), '/api/webhooks/wati/[redacted]?x=1');
  assert.equal(redactUrl('/api/tickets/abc'), '/api/tickets/abc');
});
