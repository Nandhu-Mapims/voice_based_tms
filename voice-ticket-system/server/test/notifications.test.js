import test from 'node:test';
import assert from 'node:assert/strict';
import { alertsFor } from '../src/notifications/rules.js';
import { cleanNotificationSettings } from '../src/notifications/settings.js';
import { sendTemplate, webhookStatus } from '../src/notifications/wati.js';

const ticket = { requester: 'req', hod: 'hod', assignee: 'staff' };
const people = { admins: ['admin1', 'admin2'], backupHod: 'backup', transferHeads: ['otherHod'] };
const alerts = (record) =>
  alertsFor(record, ticket, people)
    .map((a) => `${a.kind}:${a.recipient}`)
    .sort();

test('a new ticket gives the requester a receipt and the owner an assignment', () => {
  assert.deepEqual(alerts({ type: 'event', action: 'CREATED', by: 'req', to: 'hod' }), [
    'ASSIGNED:hod',
    'RECEIPT:req',
  ]);
  // Triage: nobody owns it yet.
  assert.deepEqual(alerts({ type: 'event', action: 'CREATED', by: 'req' }), ['RECEIPT:req']);
});

test('nobody is alerted about their own action', () => {
  assert.deepEqual(alerts({ type: 'event', action: 'IN_PROGRESS', by: 'hod' }), [
    'WORK_STARTED:req',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'CANCELLED', by: 'req' }), [
    'CANCELLED:hod',
    'CANCELLED:staff',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'ASSIGNEE_CHANGED', by: 'hod', to: 'hod' }), []);
  assert.deepEqual(alerts({ type: 'message', kind: 'INFO', by: 'req' }), [
    'INFO_ADDED:hod',
    'INFO_ADDED:staff',
  ]);
  assert.deepEqual(alerts({ type: 'message', kind: 'NOTE', by: 'hod' }), []);
});

test('escalation reaches the backup HoD at level 1 and admins at level 2', () => {
  assert.deepEqual(alerts({ type: 'event', action: 'ESCALATED', to: '1' }), [
    'ESCALATED:backup',
    'ESCALATED:hod',
    'ESCALATED:staff',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'ESCALATED', to: '2' }), [
    'ESCALATED:admin1',
    'ESCALATED:admin2',
    'ESCALATED:hod',
    'ESCALATED:staff',
  ]);
});

test('routing tells the new owner and the requester; a transfer request asks the other HoD', () => {
  assert.deepEqual(alerts({ type: 'event', action: 'ROUTED', by: 'admin1', to: 'hod' }), [
    'ASSIGNED:hod',
    'SENT_TO_DEPARTMENT:req',
  ]);
  assert.deepEqual(alerts({ type: 'event', action: 'TRANSFER_REQUESTED', by: 'hod' }), [
    'TRANSFER_REQUESTED:otherHod',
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
