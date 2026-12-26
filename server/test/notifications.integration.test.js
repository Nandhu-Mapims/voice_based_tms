// Phase 7 acceptance scenarios against a real MongoDB and a stand-in WATI server: in-app alerts
// from the ticket outbox, WhatsApp only to verified numbers, retries and unknown outcomes, a WATI
// outage that blocks nothing, duplicate and out-of-order delivery reports, failed deliveries
// visible and retryable, and the SLA warning. Skipped unless TEST_MONGO_URI is set. Tests run in
// order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import mongoose from 'mongoose';
import { loadConfig } from '@vts/shared/config';
import {
  AuditEvent,
  Category,
  Department,
  Employee,
  Notification,
  Ticket,
  ticketHooks,
} from '../src/models.js';
import {
  reconcileWhatsapp,
  sendPending,
  whatsappPausedUntil,
} from '../src/notifications/delivery.js';
import { dispatchPending } from '../src/notifications/dispatch.js';
import { runSlaSweep } from '../src/sla/jobs.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
const MINUTE = 60 * 1000;
const WEBHOOK_TOKEN = 'h'.repeat(40);
const ISSUE = 'The printer in the nursing station is not printing';
let api;
let config;
const tokens = {};
const ids = {};

// ---- Stand-in WATI: answers from a queue ('accept' or a status code) and records requests ----
const wati = { replies: [], requests: [], server: null };
async function startWati() {
  wati.server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    wati.requests.push({ url: req.url, auth: req.headers.authorization, body });
    const next = wati.replies.shift() ?? 'accept';
    res.setHeader('Content-Type', 'application/json');
    if (next === 'accept') {
      res.end(
        JSON.stringify({
          success: true,
          broadcast_id: `b${wati.requests.length}`,
          recipients: body.recipients.map((r) => ({
            local_message_id: r.local_message_id,
            errors: [],
          })),
        }),
      );
    } else {
      res.statusCode = next;
      if (next === 429) res.setHeader('Retry-After', '120');
      res.end('{}');
    }
  });
  wati.server.listen(0, 'localhost');
  await once(wati.server, 'listening');
  return wati.server.address().port;
}

before(async () => {
  if (skip) return;
  const port = await startWati();
  const env = {
    WATI_API_URL: `http://localhost:${port}`,
    WATI_API_TOKEN: 'test-token',
    WATI_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    APP_PUBLIC_URL: 'https://helpdesk.example',
  };
  config = loadConfig({ NODE_ENV: 'test', ...env });
  api = await startTestApi({ env, routingMode: 'AUTO' });
  const it = await Department.create({
    name: 'IT',
    code: 'IT',
    receivesTickets: true,
    businessHours: { always: true },
  });
  // IT's staff: whoever works in IT sees its tickets and picks them up.
  const staff = await api.createAccount({
    employeeId: 'ITA',
    name: 'IT Staff',
    department: it._id,
  });
  staff.set({ phone: '+919800000001', phoneVerified: true, phoneVerifiedBy: 'ADMIN' });
  await staff.save();
  await Category.create({
    code: 'IT-EQ',
    name: 'IT equipment',
    department: it,
    keywords: ['printer', 'not printing'],
  });
  await api.createAccount({ employeeId: 'EMP1', name: 'Nurse One' });
  const second = await api.createAccount({ employeeId: 'EMP2', name: 'Nurse Two' });
  second.set({ phone: '+919876543210' });
  await second.save();
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  for (const id of ['ITA', 'EMP1', 'EMP2', 'ADMIN1']) tokens[id] = await api.login(id);
  ids.emp1 = (await Employee.findOne({ employeeId: 'EMP1' }))._id;
});
after(async () => {
  if (skip) return;
  await api.close();
  wati.server.close();
  wati.server.closeAllConnections();
});

const ok = async (promise, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
};
const submit = (who, description = ISSUE) =>
  ok(api.call('POST', '/tickets', { token: tokens[who], body: { description } }), 201);
const act = (id, who, action, fields = {}) =>
  ok(
    api.call('POST', `/tickets/${id}/actions`, {
      token: tokens[who],
      body: { action, ...fields },
    }),
  );
const alerts = (who) => ok(api.call('GET', '/notifications', { token: tokens[who] }));

/** The API writes alerts just after the response; wait briefly for them. */
async function eventually(check, what) {
  for (let i = 0; i < 40; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
}
const whatsapp = (filter = {}) => Notification.find({ channel: 'WHATSAPP', ...filter }).lean();

test(
  "in-app alerts: the department's staff hear about a new ticket, nobody about their own action",
  {
    skip,
  },
  async () => {
    const ticket = await submit('EMP1');
    ids.first = ticket._id;
    assert.equal(ticket.status, 'ASSIGNED');

    const [assigned] = await eventually(async () => {
      const list = await alerts('ITA');
      return list.length && list;
    }, 'the staff alert');
    assert.equal(assigned.kind, 'ASSIGNED');
    assert.equal(assigned.ticketNumber, ticket.number);
    assert.equal(assigned.department, 'IT');
    assert.ok(!assigned.readAt);
    // The submission receipt is a WhatsApp message only, and WhatsApp is off.
    assert.deepEqual(await alerts('EMP1'), []);
    assert.equal((await whatsapp()).length, 0);
    // Dispatch writes the alert rows first and marks the records done just after.
    await eventually(async () => {
      const stored = await Ticket.findById(ticket._id).lean();
      return !stored.events.some((e) => e.outbox === 'PENDING');
    }, 'outbox records to be marked done');

    await act(ticket._id, 'ITA', 'TAKE');
    const started = await eventually(async () => {
      const list = await alerts('EMP1');
      return list.length && list;
    }, 'the requester alert');
    assert.deepEqual(
      started.map((a) => a.kind),
      ['WORK_STARTED'],
    );
    assert.equal((await alerts('ITA')).length, 1, 'nobody is told about their own action');

    // Each person reads and marks only their own alerts.
    const summary = () =>
      ok(api.call('GET', '/notifications/summary', { token: tokens.ITA })).then((s) => s.unread);
    assert.equal(await summary(), 1);
    const notMine = await ok(
      api.call('POST', '/notifications/read', {
        token: tokens.EMP1,
        body: { ids: [assigned._id] },
      }),
    );
    assert.equal(notMine.marked, 0);
    assert.equal(
      (await api.call('POST', '/notifications/read', { token: tokens.EMP1, body: { ids: 'x' } }))
        .status,
      400,
    );
    const mine = await ok(
      api.call('POST', '/notifications/read', { token: tokens.ITA, body: { all: true } }),
    );
    assert.equal(mine.marked, 1);
    assert.equal(await summary(), 0);
  },
);

test(
  'the outbox survives a stop between saving and dispatching; dispatch is idempotent',
  {
    skip,
  },
  async () => {
    const hook = ticketHooks.afterSave;
    ticketHooks.afterSave = null; // as if the API stopped straight after saving
    try {
      await act(ids.first, 'ITA', 'REPLY', { text: 'A technician is on the way' });
    } finally {
      ticketHooks.afterSave = hook;
    }
    const waiting = await Ticket.findById(ids.first).lean();
    assert.equal(waiting.messages.at(-1).outbox, 'PENDING');
    assert.equal((await alerts('EMP1')).length, 1);

    // The worker picks it up.
    const run = await dispatchPending({ config });
    assert.equal(run.tickets, 1);
    assert.deepEqual(
      (await alerts('EMP1')).map((a) => a.kind),
      ['REPLY', 'WORK_STARTED'],
    );
    const done = await Ticket.findById(ids.first).lean();
    assert.equal(done.messages.at(-1).outbox, 'DONE');

    // Running it again (e.g. two workers, or a crash before marking) writes nothing new.
    const before = await Notification.countDocuments();
    await Ticket.updateOne(
      { _id: ids.first },
      { $set: { [`messages.${done.messages.length - 1}.outbox`]: 'PENDING' } },
    );
    await dispatchPending({ config });
    assert.equal(await Notification.countDocuments(), before);
    assert.equal((await dispatchPending({ config })).tickets, 0);
  },
);

test('WhatsApp needs an admin, a reason and approved templates', { skip }, async () => {
  assert.equal(
    (await api.call('GET', '/notifications/admin/overview', { token: tokens.ITA })).status,
    403,
  );
  const put = (body) =>
    api.call('PUT', '/notifications/admin/settings', { token: tokens.ADMIN1, body });
  const templates = {
    RECEIPT: 'ticket_receipt',
    ASSIGNED: 'ticket_assigned',
    WORK_STARTED: 'work_started',
  };
  assert.equal((await put({ settings: { whatsappEnabled: true, templates } })).status, 400);
  assert.equal(
    (await put({ settings: { whatsappEnabled: true, templates: {} }, reason: 'Pilot' })).status,
    400,
  );
  const saved = await ok(
    put({ settings: { whatsappEnabled: true, templates }, reason: 'Templates approved by Meta' }),
  );
  assert.deepEqual(saved, { whatsappEnabled: true, templates, escalationContacts: [] });
  assert.ok(await AuditEvent.findOne({ action: 'NOTIFICATION_SETTINGS_UPDATED' }));
  const overview = await ok(
    api.call('GET', '/notifications/admin/overview', { token: tokens.ADMIN1 }),
  );
  assert.equal(overview.whatsapp.configured, true);
  assert.equal(overview.whatsapp.webhookConfigured, true);
});

test(
  'WhatsApp goes only to confirmed numbers of people who did not opt out',
  {
    skip,
  },
  async () => {
    const prefs = (who, body) =>
      ok(
        body
          ? api.call('PATCH', '/me/notifications', { token: tokens[who], body })
          : api.call('GET', '/me/notifications', { token: tokens[who] }),
      );
    assert.deepEqual(await prefs('EMP2'), {
      phone: '+91 ••••• •3210',
      phoneVerified: false,
      whatsappOptOut: false,
      whatsappAvailable: true,
    });
    assert.equal(
      (
        await api.call('PATCH', '/me/notifications', {
          token: tokens.EMP1,
          body: { confirmPhone: true },
        })
      ).status,
      400,
      'no number to confirm',
    );

    // No number: the receipt is recorded as skipped. The department's staff hear about a new
    // ticket in the app only, even with a verified number, so a busy department is not flooded.
    const noNumber = await submit('EMP1');
    const rows = await eventually(async () => {
      const list = await whatsapp({ ticket: noNumber._id });
      return list.length === 1 && list;
    }, 'WhatsApp rows');
    assert.deepEqual(
      rows.map((r) => [r.kind, r.status, r.error]),
      [['RECEIPT', 'SKIPPED', 'NO_NUMBER']],
    );
    assert.ok(
      await Notification.findOne({ ticket: noNumber._id, kind: 'ASSIGNED', channel: 'IN_APP' }),
    );

    // Picking a ticket up tells the requester on WhatsApp too (once their number is confirmed).
    await act(noNumber._id, 'ITA', 'TAKE');
    await eventually(
      () => Notification.findOne({ ticket: noNumber._id, kind: 'WORK_STARTED' }),
      'the work-started alert',
    );

    // A number the employee has not confirmed is not used.
    const unconfirmed = await submit('EMP2');
    const skipped = await eventually(
      () => Notification.findOne({ ticket: unconfirmed._id, kind: 'RECEIPT', channel: 'WHATSAPP' }),
      'the receipt row',
    );
    assert.equal(skipped.error, 'NUMBER_NOT_VERIFIED');

    const confirmed = await prefs('EMP2', { confirmPhone: true });
    assert.equal(confirmed.phoneVerified, true);
    assert.equal((await Employee.findOne({ employeeId: 'EMP2' })).phoneVerifiedBy, 'SELF');
    const receipt = await submit('EMP2');
    const pending = await eventually(
      () => Notification.findOne({ ticket: receipt._id, kind: 'RECEIPT', channel: 'WHATSAPP' }),
      'the receipt row',
    );
    assert.equal(pending.status, 'PENDING');

    await prefs('EMP2', { whatsappOptOut: true });
    const optedOut = await submit('EMP2');
    const none = await eventually(
      () => Notification.findOne({ ticket: optedOut._id, kind: 'RECEIPT', channel: 'WHATSAPP' }),
      'the receipt row',
    );
    assert.equal(none.error, 'OPTED_OUT');
    await prefs('EMP2', { whatsappOptOut: false });
    assert.ok(await AuditEvent.findOne({ action: 'NOTIFICATION_PREFERENCES_UPDATED' }));

    // An admin changing the number clears the confirmation.
    await ok(
      api.call('PATCH', `/employees/${ids.emp1}`, {
        token: tokens.ADMIN1,
        body: { phone: '9811111111', phoneVerified: true },
      }),
    );
    const changed = await Employee.findById(ids.emp1).lean();
    assert.deepEqual([changed.phone, changed.phoneVerified], ['+919811111111', false]);
  },
);

test(
  'the worker sends through WATI, retries, and never sends the issue text',
  {
    skip,
  },
  async () => {
    // Receipts for tickets from the employee with a confirmed number.
    for (let i = 0; i < 4; i += 1) await submit('EMP2');
    const due = await eventually(async () => {
      const list = await whatsapp({ status: 'PENDING' });
      return list.length === 5 && list;
    }, 'five receipts waiting');
    wati.replies.push('accept', 'accept', 500, 429, 401);
    const now = new Date();
    const counts = await sendPending({ config, now });
    assert.deepEqual(counts, { ACCEPTED: 2, RETRY: 1, UNCERTAIN: 1, FAILED: 1, SKIPPED: 0 });
    assert.equal(wati.requests.length, 5);
    for (const { url, auth, body } of wati.requests) {
      assert.equal(url, '/api/ext/v3/messageTemplates/send');
      assert.equal(auth, 'Bearer test-token');
      const params = Object.fromEntries(
        body.recipients[0].custom_params.map((p) => [p.name, p.value]),
      );
      assert.deepEqual(Object.keys(params), ['ticket_number', 'department', 'link']);
      assert.match(params.link, /^https:\/\/helpdesk\.example\/#\/ticket\/[0-9a-f]{24}$/);
      assert.ok(!JSON.stringify(body).includes('printer'), 'the issue text stays in the app');
    }

    const statuses = (await whatsapp({ _id: { $in: due.map((m) => m._id) } })).map((m) => m.status);
    assert.deepEqual(statuses.sort(), ['ACCEPTED', 'ACCEPTED', 'FAILED', 'PENDING', 'UNCERTAIN']);
    const limited = await Notification.findOne({
      _id: { $in: due.map((m) => m._id) },
      status: 'PENDING',
    });
    assert.ok(limited.nextAttemptAt - now >= 120 * 1000, 'WATI’s Retry-After is honoured');
    assert.equal(limited.attempts, 1);

    // A refused token pauses sending instead of burning every message.
    assert.ok(whatsappPausedUntil());
    const paused = await sendPending({ config, now: new Date(now.getTime() + 5 * MINUTE) });
    assert.equal(paused.ACCEPTED + paused.RETRY + paused.FAILED, 0);
    assert.equal(wati.requests.length, 5);
  },
);

test('an unknown outcome is sent again later; a WATI outage blocks nothing', { skip }, async () => {
  const later = new Date(Date.now() + 16 * MINUTE);
  const reconciled = await reconcileWhatsapp({ config, now: later });
  assert.equal(reconciled.retried, 1);
  assert.equal((await whatsapp({ status: 'UNCERTAIN' })).length, 0);

  // WATI goes away entirely.
  wati.server.close();
  wati.server.closeAllConnections();
  const started = Date.now();
  const ticket = await submit('EMP2');
  assert.ok(Date.now() - started < 5000);
  await ok(api.call('GET', `/tickets/${ticket._id}`, { token: tokens.ITA }));
  await eventually(async () => {
    const list = await alerts('ITA');
    return list.some((a) => a.ticket === ticket._id);
  }, 'the in-app alert');

  const counts = await sendPending({ config, now: new Date(Date.now() + 20 * MINUTE) });
  assert.equal(counts.ACCEPTED, 0);
  assert.ok(counts.RETRY >= 3, JSON.stringify(counts));
  const waiting = await whatsapp({ ticket: ticket._id, kind: 'RECEIPT' });
  assert.equal(waiting[0].status, 'PENDING');
  assert.match(waiting[0].error, /Could not reach WATI/);
});

test(
  'delivery reports: repeats are ignored, late reports never downgrade, tickets are untouched',
  {
    skip,
  },
  async () => {
    const [first, second] = await whatsapp({ status: 'ACCEPTED' });
    const ticketBefore = await Ticket.findById(first.ticket).lean();
    const hook = (body, token = WEBHOOK_TOKEN) =>
      api.call('POST', `/webhooks/wati/${token}`, { body });
    const delivered = {
      eventType: 'sentMessageDELIVERED_v2',
      statusString: 'Delivered',
      id: 'evt-1',
      localMessageId: String(first._id),
      whatsappMessageId: 'wamid.1',
      timestamp: '1764750000',
    };

    assert.equal((await hook(delivered, 'x'.repeat(40))).status, 404);
    assert.deepEqual(await ok(hook(delivered)), {
      ok: true,
      applied: 1,
      duplicate: 0,
      unmatched: 0,
      ignored: 0,
    });
    assert.equal((await ok(hook([delivered, delivered]))).duplicate, 2);
    const late = {
      eventType: 'templateMessageSent_v2',
      statusString: 'SENT',
      id: 'evt-0',
      localMessageId: String(first._id),
      timestamp: '1764749990',
    };
    await ok(hook(late));
    let message = await Notification.findById(first._id).lean();
    assert.equal(message.status, 'DELIVERED', 'a late "sent" does not undo "delivered"');
    assert.equal(message.provider.whatsappMessageId, 'wamid.1');
    assert.ok(message.deliveredAt);

    // Matched by WhatsApp's message id alone.
    await ok(
      hook({
        eventType: 'sentMessageREAD_v2',
        statusString: 'Read',
        whatsappMessageId: 'wamid.1',
        id: 'evt-2',
      }),
    );
    message = await Notification.findById(first._id).lean();
    assert.equal(message.status, 'READ');

    const failed = await ok(
      hook([
        {
          eventType: 'templateMessageFailed',
          statusString: 'Failed',
          id: 'evt-3',
          localMessageId: String(second._id),
          failedCode: '131026',
          failedDetail: 'Message undeliverable',
        },
        {
          eventType: 'sentMessageDELIVERED_v2',
          id: 'evt-4',
          localMessageId: String(new mongoose.Types.ObjectId()),
        },
        'not an event',
        { eventType: 'message', id: 'evt-5' },
      ]),
    );
    assert.deepEqual(
      [failed.applied, failed.unmatched, failed.ignored],
      [1, 1, 2],
      JSON.stringify(failed),
    );
    const undelivered = await Notification.findById(second._id).lean();
    assert.equal(undelivered.status, 'FAILED');
    assert.equal(undelivered.provider.failedCode, '131026');

    const ticketAfter = await Ticket.findById(first.ticket).lean();
    assert.equal(ticketAfter.status, ticketBefore.status);
    assert.equal(ticketAfter.events.length, ticketBefore.events.length);
    assert.equal(ticketAfter.__v, ticketBefore.__v);
  },
);

test('failed deliveries are visible to admins and can be sent again', { skip }, async () => {
  assert.equal(
    (await api.call('GET', '/notifications/admin/deliveries', { token: tokens.EMP2 })).status,
    403,
  );
  const failed = await ok(
    api.call('GET', '/notifications/admin/deliveries?status=FAILED', { token: tokens.ADMIN1 }),
  );
  assert.equal(failed.length, 2);
  for (const row of failed) {
    assert.ok(row.recipient.name);
    assert.ok(!row.to.includes('98000'), 'numbers are masked');
    assert.ok(row.error);
  }
  const retry = (id) =>
    api.call('POST', `/notifications/admin/deliveries/${id}/retry`, { token: tokens.ADMIN1 });
  const authFailed = failed.find((row) => /token/.test(row.error));
  await ok(retry(authFailed._id));
  const again = await Notification.findById(authFailed._id).lean();
  assert.deepEqual([again.status, again.attempts, again.error], ['PENDING', 0, null]);
  assert.ok(await AuditEvent.findOne({ action: 'NOTIFICATION_RETRIED' }));
  const read = await Notification.findOne({ channel: 'WHATSAPP', status: 'READ' });
  assert.equal((await retry(read._id)).status, 409);

  const overview = await ok(
    api.call('GET', '/notifications/admin/overview?days=1', { token: tokens.ADMIN1 }),
  );
  assert.ok(overview.byStatus.FAILED >= 1);
  // The receipt and the work-started alert of the employee with no number.
  assert.equal(overview.skipped.NO_NUMBER, 2);
  assert.equal(overview.unmatchedReports, 1);
  const contacts = await ok(
    api.call('GET', '/notifications/admin/contacts', { token: tokens.ADMIN1 }),
  );
  assert.deepEqual(contacts.departments, [
    { _id: contacts.departments[0]._id, name: 'IT', staff: 1, ready: 1 },
  ]);
});

test(
  'the SLA warning alerts the department once, before the target is missed',
  {
    skip,
  },
  async () => {
    const now = new Date();
    await Ticket.updateOne({ _id: ids.first }, { $set: { 'sla.warnAt': new Date(now - MINUTE) } });
    const first = await runSlaSweep({ now });
    assert.equal(first.warned, 1);
    await eventually(async () => {
      const list = await alerts('ITA');
      return list.some((a) => a.kind === 'SLA_WARNING' && a.ticket === ids.first);
    }, 'the SLA warning');
    assert.equal((await runSlaSweep({ now })).warned, 0);
    const ticket = await ok(api.call('GET', `/tickets/${ids.first}`, { token: tokens.EMP1 }));
    assert.ok(!ticket.events.some((e) => e.action === 'SLA_WARNING'), 'the warning is internal');
  },
);
