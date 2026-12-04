// Operations can see a stuck queue: the status endpoint (admin) and the worker's check report a
// stopped worker, alerts waiting in the outbox and overdue WhatsApp messages.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Notification, Ticket } from '../src/models.js';
import { queueStatus, recordHeartbeat } from '../src/ops/status.js';
import { skipWithoutMongo as skip, startTestApi } from './support.js';

let api;
let admin;
let employee;
const MINUTE = 60 * 1000;

before(async () => {
  if (skip) return;
  api = await startTestApi();
  await api.createAccount({ employeeId: 'OPS-A', name: 'Ops Admin', role: 'ADMIN' });
  const staff = await api.createAccount({ employeeId: 'OPS-E', name: 'Ops Employee' });
  employee = staff._id;
  admin = await api.login('OPS-A');
});
after(async () => api?.close());

const codes = (status) => status.problems.map((p) => p.code).sort();

test(
  'a worker that never reported is a problem; a fresh heartbeat clears it',
  { skip },
  async () => {
    const first = await api.call('GET', '/settings/status', { token: admin });
    assert.equal(first.status, 200);
    assert.deepEqual(codes(first.data), ['WORKER_STOPPED']);
    assert.equal(first.data.security.virusCheck, false);

    await recordHeartbeat({ notifications: { lastOk: new Date() } });
    const second = await api.call('GET', '/settings/status', { token: admin });
    assert.equal(second.data.ok, true, JSON.stringify(second.data.problems));

    // Ten minutes later without another heartbeat, it is stale again.
    const later = await queueStatus(new Date(Date.now() + 10 * MINUTE));
    assert.ok(codes(later).includes('WORKER_STOPPED'));
  },
);

test(
  'alerts waiting in the outbox and overdue WhatsApp messages are reported',
  { skip },
  async () => {
    const old = new Date(Date.now() - 20 * MINUTE);
    // Stand in for a dispatch that never happened: an old event still marked PENDING.
    await Ticket.collection.insertOne({
      number: 'TKT-OPS-1',
      requester: employee,
      status: 'TRIAGE',
      description: 'Printer in the ops test is broken',
      events: [{ action: 'CREATED', by: employee, at: old, outbox: 'PENDING' }],
    });
    await Notification.create({
      dedupeKey: 'ops-test',
      kind: 'RECEIPT',
      channel: 'WHATSAPP',
      recipient: employee,
      status: 'PENDING',
      nextAttemptAt: old,
    });
    await recordHeartbeat({
      notifications: { lastOk: new Date(), lastError: new Date(Date.now() + 1) },
    });

    const status = await queueStatus();
    assert.deepEqual(codes(status), ['JOB_FAILING', 'OUTBOX_STUCK', 'WHATSAPP_BACKLOG']);
    assert.equal(status.outbox.stuckTickets, 1);
    assert.equal(status.whatsapp.overdue, 1);
  },
);

test('only admins see the status', { skip }, async () => {
  const token = await api.login('OPS-E');
  assert.equal((await api.call('GET', '/settings/status', { token })).status, 403);
});
