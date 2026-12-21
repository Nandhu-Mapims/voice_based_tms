import test from 'node:test';
import assert from 'node:assert/strict';
import { alertsFor } from '../src/notifications/rules.js';
import { cleanNotificationSettings } from '../src/notifications/settings.js';
import { sendTemplate, webhookStatus } from '../src/notifications/wati.js';

const people = {
  admins: ['admin1', 'admin2'],
  staff: ['s1', 's2'],
  transferStaff: ['t1', 't2'],
};
const picked = { requester: 'req', assignee: 's1' };
const unpicked = { requester: 'req' };
const alertsOf = (record, ticket = picked) =>
  alertsFor(record, ticket, people)
    .map((a) => `${a.kind}:${a.recipient}${a.appOnly ? ' (app)' : ''}`)
    .sort();
const alerts = (record) => alertsOf(record, picked);

test("a new ticket gives the requester a receipt and alerts the department's staff in the app", () => {
  assert.deepEqual(
    alertsOf({ type: 'event', action: 'CREATED', by: 'req', to: 'dept' }, unpicked),
    ['ASSIGNED:s1 (app)', 'ASSIGNED:s2 (app)', 'RECEIPT:req'],
  );
  // Triage: it is not with a department yet.
  assert.deepEqual(alertsOf({ type: 'event', action: 'CREATED', by: 'req' }, unpicked), [
    'RECEIPT:req',
  ]);
});

test('nobody is alerted about their own action', () => {
  assert.deepEqual(alerts({ type: 'event', action: 'IN_PROGRESS', by: 's1' }), [
    'WORK_STARTED:req',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'CANCELLED', by: 'req' }), ['CANCELLED:s1']);
  assert.deepEqual(alerts({ type: 'event', action: 'ASSIGNEE_CHANGED', by: 's1', to: 's1' }), []);
  assert.deepEqual(alerts({ type: 'message', kind: 'NOTE', by: 's1' }), []);
});

test('whoever picked the ticket up hears about it; before that, the whole department does', () => {
  assert.deepEqual(alerts({ type: 'message', kind: 'INFO', by: 'req' }), ['INFO_ADDED:s1']);
  assert.deepEqual(alertsOf({ type: 'message', kind: 'INFO', by: 'req' }, unpicked), [
    'INFO_ADDED:s1 (app)',
    'INFO_ADDED:s2 (app)',
  ]);
});

test('escalation reaches the department at level 1 and also admins at level 2', () => {
  assert.deepEqual(alertsOf({ type: 'event', action: 'ESCALATED', to: '1' }, unpicked), [
    'ESCALATED:s1 (app)',
    'ESCALATED:s2 (app)',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'ESCALATED', to: '2' }), [
    'ESCALATED:admin1',
    'ESCALATED:admin2',
    'ESCALATED:s1',
  ]);
});

test("routing tells the department's staff and the requester; a transfer request asks the other department", () => {
  assert.deepEqual(alertsOf({ type: 'event', action: 'ROUTED', by: 'admin1' }, unpicked), [
    'ASSIGNED:s1 (app)',
    'ASSIGNED:s2 (app)',
    'SENT_TO_DEPARTMENT:req',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'TRANSFER_REQUESTED', by: 's1' }), [
    'TRANSFER_REQUESTED:t1 (app)',
    'TRANSFER_REQUESTED:t2 (app)',
  ]);
});

test('notification settings accept approved template names only', () => {
  assert.deepEqual(
    cleanNotificationSettings(
      { whatsappEnabled: true, templates: { RESOLVED: ' ticket_resolved_v1 ', REPLY: '' } },
      { configured: true },
    ),
    {
      whatsappEnabled: true,
      templates: { RESOLVED: 'ticket_resolved_v1' },
      escalationContacts: [],
    },
  );
  assert.throws(
    () => cleanNotificationSettings({ whatsappEnabled: false, templates: { NOPE: 'x' } }, {}),
    /Unknown alert kind/,
  );
  assert.throws(
    () =>
      cleanNotificationSettings({ whatsappEnabled: false, templates: { REPLY: 'Has Space' } }, {}),
    /approved name/,
  );
  assert.throws(
    () =>
      cleanNotificationSettings(
        { whatsappEnabled: true, templates: { REPLY: 'r' } },
        { configured: false },
      ),
    /not configured/,
  );
  assert.throws(
    () => cleanNotificationSettings({ whatsappEnabled: true, templates: {} }, { configured: true }),
    /at least one/,
  );
});

// ---- WATI client with a stand-in fetch ----
const settings = { apiUrl: 'https://wati.example/123', token: 'secret', timeoutMs: 1000 };
const message = {
  template: 'ticket_update',
  broadcastName: 'helpdesk-reply-20261203',
  to: '919876543210',
  localMessageId: 'abc',
  params: { ticket_number: 'T-1', department: 'IT', link: '' },
};
const reply =
  (status, body, headers = {}) =>
  async () =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
const send = (fetchImpl) => sendTemplate(settings, message, { fetchImpl });

test('WATI request: V3 endpoint, bearer token, one recipient with named parameters', async () => {
  let seen;
  const result = await send(async (url, init) => {
    seen = { url, init, body: JSON.parse(init.body) };
    return new Response(
      JSON.stringify({
        success: true,
        broadcast_id: 'b1',
        recipients: [{ local_message_id: 'abc', errors: [] }],
      }),
    );
  });
  assert.deepEqual(result, { outcome: 'ACCEPTED', broadcastId: 'b1' });
  assert.equal(seen.url, 'https://wati.example/123/api/ext/v3/messageTemplates/send');
  assert.equal(seen.init.headers.Authorization, 'Bearer secret');
  assert.equal(seen.body.template_name, 'ticket_update');
  assert.deepEqual(seen.body.recipients[0].custom_params, [
    { name: 'ticket_number', value: 'T-1' },
    { name: 'department', value: 'IT' },
    { name: 'link', value: '' },
  ]);
  assert.equal(seen.body.recipients[0].phone_number, '919876543210');
});

test('WATI outcomes: a 200 can still be a failure', async () => {
  assert.equal((await send(reply(200, { success: false, error: 'bad' }))).outcome, 'FAILED');
  // The recipient is missing from the answer: WATI did not take it.
  assert.equal((await send(reply(200, { success: true, recipients: [] }))).outcome, 'FAILED');
  const withErrors = await send(
    reply(200, {
      success: true,
      recipients: [{ local_message_id: 'abc', errors: ['Invalid number'] }],
    }),
  );
  assert.equal(withErrors.outcome, 'FAILED');
  assert.match(withErrors.error, /Invalid number/);
});

test('WATI outcomes: rate limit retries, 5xx and timeouts are uncertain, auth pauses', async () => {
  const limited = await send(reply(429, {}, { 'Retry-After': '30' }));
  assert.deepEqual(
    { outcome: limited.outcome, wait: limited.retryAfterMs },
    { outcome: 'RETRY', wait: 30000 },
  );
  assert.equal((await send(reply(503, { message: 'down' }))).outcome, 'UNCERTAIN');
  const auth = await send(reply(401, {}));
  assert.equal(auth.outcome, 'FAILED');
  assert.equal(auth.auth, true);
  assert.equal((await send(reply(400, { message: 'template' }))).outcome, 'FAILED');

  const refused = Object.assign(new TypeError('fetch failed'), {
    cause: { code: 'ECONNREFUSED' },
  });
  assert.equal(
    (
      await send(async () => {
        throw refused;
      })
    ).outcome,
    'RETRY',
  );
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const timedOut = await send(async () => {
    throw timeout;
  });
  assert.equal(timedOut.outcome, 'UNCERTAIN');
  assert.match(timedOut.error, /in time/);
});

test('webhook statuses are normalised from the event type or status text', () => {
  assert.equal(
    webhookStatus({ eventType: 'templateMessageSent_v2', statusString: 'SENT' }),
    'SENT',
  );
  assert.equal(webhookStatus({ eventType: 'sentMessageDELIVERED_v2' }), 'DELIVERED');
  assert.equal(webhookStatus({ eventType: 'sentMessageREAD', statusString: 'Read' }), 'READ');
  assert.equal(webhookStatus({ eventType: 'sentMessageREPLIED' }), 'READ');
  assert.equal(webhookStatus({ eventType: 'templateMessageFailed' }), 'FAILED');
  assert.equal(webhookStatus({ eventType: 'message' }), null);
});
