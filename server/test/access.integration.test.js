// Phase 9 access test: every API route is found by walking the Express app, so a new route is
// covered without editing this file. Each route is called anonymously, as an ordinary employee and
// as an admin who has not passed two-step sign-in, and the answers are checked against the
// policy below. Set ACCESS_REPORT=<file.md> to also write the access matrix as a report.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { codeForStep, stepAt } from '../src/totp.js';
import { skipWithoutMongo as skip, startTestApi } from './support.js';

/** Routes anyone may call: sign-in steps and the WATI webhook (its own secret token). */
const PUBLIC = new Set(['POST /auth/login', 'POST /auth/mfa', 'POST /webhooks/wati/:token']);
/** What a session signed in with the default password may do: see who it is, choose a password. */
const PASSWORD_CHANGE = new Set(['GET /me', 'GET /me/profile', 'POST /auth/change-password']);
/** What an admin without the second step may still do: see who they are and set it up. */
const MFA_SETUP = new Set([
  'GET /me',
  'GET /me/profile',
  'POST /auth/change-password',
  'POST /auth/mfa/setup',
  'POST /auth/mfa/enable',
]);
/**
 * Routes an ordinary employee (on no department's staff, nothing picked up) may reach. Every other route must
 * answer them 403 (role) or 404 (an object they cannot see). Ticket routes check each object, so
 * the employee reaches them but sees only their own tickets (covered by the ticket tests).
 */
const EMPLOYEE = new Set([
  'GET /me',
  'POST /auth/change-password',
  'POST /auth/mfa/setup',
  'POST /auth/mfa/enable',
  'POST /auth/mfa/disable',
  'POST /transcribe',
  'GET /transcribe/status',
  'POST /tickets',
  'POST /tickets/suggest',
  'POST /tickets/summary',
  'GET /tickets/departments',
  'GET /tickets',
  'GET /tickets/queue-summary',
  'GET /notifications',
  'GET /notifications/summary',
  'POST /notifications/read',
  'GET /me/notifications',
  'PATCH /me/notifications',
  'GET /me/profile',
  'PATCH /me/profile',
  'GET /me/ratings',
]);

export function listRoutes(app) {
  const api = app._router.stack.find((layer) => layer.handle?.stack && layer.regexp.test('/api'));
  const routes = [];
  const walk = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = [layer.route.path].flat();
        for (const method of Object.keys(layer.route.methods))
          for (const path of paths) routes.push({ method: method.toUpperCase(), path });
      } else if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };
  walk(api.handle.stack);
  return routes;
}

const bodyFor = (route) => (['GET', 'DELETE'].includes(route.method) ? undefined : {});
const fill = (path) =>
  path.replace(/:(\w+)/g, (_m, name) =>
    name === 'token' ? 'x'.repeat(40) : new mongoose.Types.ObjectId().toString(),
  );

let api;
let routes;
const tokens = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({
    env: {
      ADMIN_MFA_REQUIRED: 'true',
      LOGIN_LOCKOUT_THRESHOLD: '3',
      DEFAULT_PASSWORD: 'Access-Default-1',
    },
  });
  routes = listRoutes(api.app);
  await api.createAccount({ employeeId: 'ACC-E1', name: 'Plain Employee' });
  await api.createAccount({ employeeId: 'ACC-A1', name: 'New Admin', role: 'ADMIN' });
  tokens.employee = await api.login('ACC-E1');
  tokens.adminNoMfa = await api.login('ACC-A1');
  // No password of their own (as after an HR import): signs in with the default one.
  await api.createAccount({ employeeId: 'ACC-N1', name: 'New Joiner', password: null });
  tokens.defaultPassword = await api.login('ACC-N1', 'Access-Default-1');
});
after(async () => api?.close());

const key = (route) => `${route.method} ${route.path}`;
const matrix = new Map();
const record = (route, column, status) => {
  const row = matrix.get(key(route)) ?? {};
  row[column] = status;
  matrix.set(key(route), row);
};

test('the route inventory finds the API', { skip }, () => {
  assert.ok(routes.length > 80, `found ${routes.length} routes`);
  for (const name of [...PUBLIC, ...PASSWORD_CHANGE, ...MFA_SETUP, ...EMPLOYEE])
    assert.ok(
      routes.some((r) => key(r) === name),
      `${name} is listed in the policy but not found`,
    );
});

test(
  'every route except sign-in and the webhook refuses a call without a session',
  { skip },
  async () => {
    for (const route of routes) {
      const { status } = await api.call(route.method, fill(route.path), { body: bodyFor(route) });
      record(route, 'anonymous', status);
      if (PUBLIC.has(key(route))) assert.notEqual(status, 500, key(route));
      else assert.equal(status, 401, `${key(route)} answered ${status} without a session`);
    }
    // A forged or wrong-purpose token is not a session either.
    const forged = await api.call('GET', '/me', { token: 'eyJhbGciOiJub25lIn0.e30.' });
    assert.equal(forged.status, 401);
  },
);

test('an ordinary employee reaches only employee routes', { skip }, async () => {
  for (const route of routes) {
    if (PUBLIC.has(key(route))) continue;
    const { status } = await api.call(route.method, fill(route.path), {
      token: tokens.employee,
      body: bodyFor(route),
    });
    record(route, 'employee', status);
    assert.notEqual(status, 500, `${key(route)} failed for an employee`);
    if (!EMPLOYEE.has(key(route)))
      assert.ok(
        [403, 404].includes(status),
        `${key(route)} answered ${status} to an ordinary employee`,
      );
  }
});

test('a session with the default password can only choose a password', { skip }, async () => {
  for (const route of routes) {
    if (PUBLIC.has(key(route))) continue;
    const { status, data } = await api.call(route.method, fill(route.path), {
      token: tokens.defaultPassword,
      body: bodyFor(route),
    });
    record(route, 'defaultPassword', status);
    if (PASSWORD_CHANGE.has(key(route))) continue;
    assert.equal(status, 403, `${key(route)} answered ${status} before the password was chosen`);
    assert.equal(data.code, 'PASSWORD_CHANGE_REQUIRED');
  }
});

test('an admin without two-step sign-in can only set it up', { skip }, async () => {
  for (const route of routes) {
    if (PUBLIC.has(key(route))) continue;
    const { status, data } = await api.call(route.method, fill(route.path), {
      token: tokens.adminNoMfa,
      body: bodyFor(route),
    });
    record(route, 'adminNoMfa', status);
    if (MFA_SETUP.has(key(route))) continue;
    assert.equal(status, 403, `${key(route)} answered ${status} before two-step sign-in`);
    assert.equal(data.code, 'MFA_SETUP_REQUIRED');
  }
});

test(
  'after setting up the app the admin signs in with a code, once per code',
  { skip },
  async () => {
    const setup = await api.call('POST', '/auth/mfa/setup', { token: tokens.adminNoMfa });
    assert.equal(setup.status, 200);
    const step0 = stepAt();
    assert.match(setup.data.uri, /^otpauth:\/\/totp\//);
    const enabled = await api.call('POST', '/auth/mfa/enable', {
      token: tokens.adminNoMfa,
      body: { code: codeForStep(setup.data.secret, step0) },
    });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.data.user.mfa.setupNeeded, false);
    // The old session ended; the new one works for admin pages.
    assert.equal((await api.call('GET', '/me', { token: tokens.adminNoMfa })).status, 401);
    assert.equal((await api.call('GET', '/sla/policy', { token: enabled.data.token })).status, 200);

    // The password alone no longer gives a session.
    const step1 = await api.call('POST', '/auth/login', {
      body: { employeeId: 'ACC-A1', password: 'integration-pass-1234' },
    });
    assert.equal(step1.status, 200);
    assert.equal(step1.data.token, undefined);
    assert.equal(step1.data.mfaRequired, true);
    // The challenge is not a session.
    assert.equal((await api.call('GET', '/me', { token: step1.data.mfaToken })).status, 401);

    // The code used to turn it on cannot be used again; the next one can.
    const reused = await api.call('POST', '/auth/mfa', {
      body: { mfaToken: step1.data.mfaToken, code: codeForStep(setup.data.secret, step0) },
    });
    assert.equal(reused.status, 401);
    const next = await api.call('POST', '/auth/mfa', {
      body: { mfaToken: step1.data.mfaToken, code: codeForStep(setup.data.secret, step0 + 1) },
    });
    assert.equal(next.status, 200);
    assert.ok(next.data.token);
    assert.equal((await api.call('GET', '/sla/policy', { token: next.data.token })).status, 200);

    // Admins cannot turn it off; another admin resets it (audited), which ends the sessions.
    const off = await api.call('POST', '/auth/mfa/disable', {
      token: next.data.token,
      body: { password: 'integration-pass-1234', code: '000000' },
    });
    assert.equal(off.status, 403);
    const self = await api.call('GET', '/me', { token: next.data.token });
    const selfReset = await api.call('POST', `/employees/${self.data.id}/reset-mfa`, {
      token: next.data.token,
      body: { reason: 'testing self reset' },
    });
    assert.equal(selfReset.status, 403);
  },
);

test('wrong codes count towards the lockout', { skip }, async () => {
  await api.createAccount({ employeeId: 'ACC-E2', name: 'Careful Employee' });
  const session = await api.login('ACC-E2');
  const setup = await api.call('POST', '/auth/mfa/setup', { token: session });
  await api.call('POST', '/auth/mfa/enable', {
    token: session,
    body: { code: codeForStep(setup.data.secret, stepAt()) },
  });
  let last;
  for (let i = 0; i < 10; i++) {
    const step1 = await api.call('POST', '/auth/login', {
      body: { employeeId: 'ACC-E2', password: 'integration-pass-1234' },
    });
    if (step1.status === 423) {
      last = step1;
      break;
    }
    last = await api.call('POST', '/auth/mfa', {
      body: { employeeId: 'ACC-E2', mfaToken: step1.data.mfaToken, code: '000000' },
    });
    if (last.status === 423) break;
  }
  assert.equal(last.status, 423, 'locked after repeated wrong codes');
});

after(async () => {
  if (skip || !process.env.ACCESS_REPORT) return;
  const lines = [
    '| Route | No session | Employee | Default password | Admin before two-step |',
    '| --- | --- | --- | --- | --- |',
    ...[...matrix.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([name, row]) =>
          `| \`${name}\` | ${row.anonymous ?? ''} | ${row.employee ?? ''} | ${row.defaultPassword ?? ''} | ${row.adminNoMfa ?? ''} |`,
      ),
  ];
  await writeFile(process.env.ACCESS_REPORT, `${lines.join('\n')}\n`);
});
