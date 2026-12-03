// Phase 6 acceptance scenarios through the HTTP API against a real MongoDB: the pilot path from
// submission to closure with delegation, information requests and a reopen; department isolation;
// transfers; restricted tickets; internal notes; SLA escalation and the approved auto-close.
// Skipped unless TEST_MONGO_URI is set. Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { AuditEvent, Category, Department, RoutingExample, Ticket } from '../src/models.js';
import { runSlaSweep } from '../src/sla/jobs.js';
import { RESTRICTED_TEXT } from '../src/tickets/detail.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
let api;
const tokens = {};
const ids = {};
const HOUR = 60 * 60 * 1000;

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingMode: 'AUTO' });
  const account = (employeeId, name, role, department) =>
    api.createAccount({ employeeId, name, role, department });
  const ward = await Department.create({ name: 'Ward 3', code: 'W3' });
  const [itHead, itBackup, maintHead, hrHead] = await Promise.all([
    account('HODIT', 'IT Head', 'HOD'),
    account('BKIT', 'IT Backup', 'HOD'),
    account('HODMT', 'Maintenance Head', 'HOD'),
    account('HODHR', 'HR Head', 'HOD'),
  ]);
  // The clocks run around the clock in IT so the due times below do not depend on the hour.
  const it = await Department.create({
    name: 'IT',
    code: 'IT',
    receivesTickets: true,
    hod: itHead._id,
    backupHod: itBackup._id,
    businessHours: { always: true },
  });
  const maint = await Department.create({
    name: 'Maintenance',
    code: 'MAINT',
    receivesTickets: true,
    hod: maintHead._id,
  });
  const hr = await Department.create({
    name: 'HR',
    code: 'HR',
    receivesTickets: true,
    hod: hrHead._id,
  });
  await account('TECH1', 'IT Technician', 'EMPLOYEE', it._id);
  await account('EMP1', 'Nurse One', 'EMPLOYEE', ward._id);
  await account('ADMIN1', 'Admin', 'ADMIN');
  await Category.create([
    { code: 'IT-EQ', name: 'IT equipment', department: it, keywords: ['printer', 'not printing'] },
    { code: 'AC', name: 'Air conditioning', department: maint, keywords: ['ac', 'not cooling'] },
    {
      code: 'PAYROLL',
      name: 'Payroll',
      department: hr,
      keywords: ['salary'],
      restricted: true,
    },
  ]);
  Object.assign(ids, { it: it.id, maint: maint.id, hr: hr.id });
  for (const id of ['HODIT', 'BKIT', 'HODMT', 'HODHR', 'TECH1', 'EMP1', 'ADMIN1'])
    tokens[id] = await api.login(id);
});
after(async () => {
  if (!skip) await api.close();
});

const submit = async (description, token = tokens.EMP1) => {
  const result = await api.call('POST', '/tickets', { token, body: { description } });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
};
const view = async (id, who) => {
  const result = await api.call('GET', `/tickets/${id}`, { token: tokens[who] });
  return result.status === 200 ? result.data : result.status;
};
const act = (id, who, action, fields = {}) =>
  api.call('POST', `/tickets/${id}/actions`, { token: tokens[who], body: { action, ...fields } });
const ok = async (promise) => {
  const result = await promise;
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
};

test('the pilot path: delegation, a question, a rejected fix and closure', { skip }, async () => {
  const created = await submit('The printer in the nursing station is not printing');
  ids.pilot = created._id;
  const id = ids.pilot;
  assert.equal(created.status, 'ASSIGNED');

  const asHead = await view(id, 'HODIT');
  assert.ok(asHead.sla.responseDueAt, 'the clocks start when IT receives the ticket');
  const firstDue = new Date(asHead.sla.responseDueAt);
  const asRequester = await view(id, 'EMP1');
  assert.equal(asRequester.sla, undefined);
  assert.equal(asRequester.priority, undefined);

  // A priority change needs a reason, is recorded with old and new value, and moves the due time.
  assert.equal((await act(id, 'HODIT', 'PRIORITY', { priority: 'URGENT' })).status, 400);
  const urgent = await ok(
    act(id, 'HODIT', 'PRIORITY', { priority: 'URGENT', text: 'Discharge summaries waiting' }),
  );
  assert.equal(urgent.priority, 'URGENT');
  assert.ok(new Date(urgent.sla.responseDueAt) < firstDue);
  const change = urgent.events.find((e) => e.action === 'PRIORITY_CHANGED');
  assert.deepEqual([change.from, change.to, change.by], ['NORMAL', 'URGENT', 'IT Head']);

  // Delegation is limited to the department's staff.
  const staff = await ok(api.call('GET', `/tickets/${id}/assignees`, { token: tokens.HODIT }));
  const tech = staff.find((e) => e.employeeId === 'TECH1');
  assert.ok(tech);
  assert.ok(!staff.some((e) => e.employeeId === 'EMP1'));
  const outsider = (await api.call('GET', '/me', { token: tokens.EMP1 })).data.id;
  assert.equal((await act(id, 'HODIT', 'ASSIGN', { assigneeId: outsider })).status, 400);
  await ok(act(id, 'HODIT', 'ASSIGN', { assigneeId: tech._id }));
  assert.equal((await api.call('GET', '/me', { token: tokens.TECH1 })).data.assignedOpen, 1);
  const techQueue = await ok(api.call('GET', '/tickets?scope=queue', { token: tokens.TECH1 }));
  assert.deepEqual(
    techQueue.map((t) => t._id),
    [id],
  );
  assert.ok(!(await view(id, 'TECH1')).actions.includes('ASSIGN'), 'staff do not re-delegate');

  await ok(act(id, 'TECH1', 'START'));
  await ok(act(id, 'TECH1', 'NOTE', { text: 'Fuser unit worn; spare in store' }));
  const asked = await ok(
    act(id, 'TECH1', 'REQUEST_INFO', { text: 'Which printer: left or right?' }),
  );
  assert.equal(asked.status, 'INFO_REQUESTED');
  assert.equal(asked.sla.paused, true, 'the clock pauses while the requester is asked');

  const waiting = await view(id, 'EMP1');
  assert.deepEqual(
    waiting.messages.map((m) => m.kind),
    ['INFO_REQUEST'],
    'the internal note is not shown to the requester',
  );
  assert.ok(!waiting.events.some((e) => e.action === 'ASSIGNEE_CHANGED'));
  assert.ok(!waiting.events.some((e) => e.action === 'PRIORITY_CHANGED'));
  assert.equal(waiting.assignee, undefined);

  const answered = await ok(act(id, 'EMP1', 'ADD_INFO', { text: 'The one on the left' }));
  assert.equal(answered.status, 'IN_PROGRESS');
  assert.equal((await view(id, 'TECH1')).sla.paused, false);

  await ok(act(id, 'TECH1', 'RESOLVE', { text: 'Replaced the fuser unit' }));
  assert.equal((await act(id, 'EMP1', 'REOPEN')).status, 400, 'rejecting a fix needs a reason');
  const reopened = await ok(act(id, 'EMP1', 'REOPEN', { text: 'Still smudging the pages' }));
  assert.equal(reopened.status, 'IN_PROGRESS');
  assert.equal(reopened.reopenCount, 1);
  assert.equal(reopened.resolution, null);

  await ok(act(id, 'TECH1', 'RESOLVE', { text: 'Replaced the drum as well' }));
  const closed = await ok(act(id, 'EMP1', 'CONFIRM'));
  assert.equal(closed.status, 'CLOSED');
  assert.deepEqual(closed.actions, ['REOPEN'], 'reopening stays possible for a while');
  assert.equal((await api.call('GET', '/me', { token: tokens.TECH1 })).data.assignedOpen, 0);

  const internal = await view(id, 'HODIT');
  assert.deepEqual(
    internal.messages.map((m) => [m.kind, m.internal]),
    [
      ['NOTE', true],
      ['INFO_REQUEST', false],
      ['INFO', false],
      ['RESOLUTION', false],
      ['RESOLUTION', false],
    ],
  );
});

test('another department cannot see or act on the ticket', { skip }, async () => {
  assert.equal(await view(ids.pilot, 'HODMT'), 404);
  assert.equal((await act(ids.pilot, 'HODMT', 'NOTE', { text: 'Hello there' })).status, 404);
  const queue = await ok(api.call('GET', '/tickets?scope=queue&view=all', { token: tokens.HODMT }));
  assert.ok(!queue.some((t) => t._id === ids.pilot));
  assert.equal(
    (await api.call('GET', `/tickets/${ids.pilot}/assignees`, { token: tokens.TECH1 })).status,
    403,
  );
});

test('a transfer waits for the receiving HoD, who may decline or accept it', { skip }, async () => {
  // Routed to IT by the printer; IT finds the real problem is the room's air conditioning.
  const { _id: id, status } = await submit('Printer not printing and the room is too warm today');
  assert.equal(status, 'ASSIGNED');
  const targets = await ok(
    api.call('GET', `/tickets/${id}/transfer-targets`, { token: tokens.HODIT }),
  );
  assert.deepEqual(
    targets.map((d) => d.name),
    ['HR', 'Maintenance'],
  );
  assert.equal(
    (await api.call('GET', `/tickets/${id}/transfer-targets`, { token: tokens.EMP1 })).status,
    403,
  );
  assert.equal(
    (await act(id, 'HODIT', 'TRANSFER_REQUEST', { departmentId: ids.maint })).status,
    400,
  );
  const asked = await ok(
    act(id, 'HODIT', 'TRANSFER_REQUEST', { departmentId: ids.maint, text: 'Room temperature: AC' }),
  );
  assert.equal(asked.transfer.status, 'PENDING');
  assert.equal((await view(id, 'EMP1')).transfer, undefined, 'the requester is not told yet');

  const incoming = await view(id, 'HODMT');
  assert.deepEqual(incoming.actions, ['TRANSFER_ACCEPT', 'TRANSFER_DECLINE']);
  const summary = await ok(api.call('GET', '/tickets/queue-summary', { token: tokens.HODMT }));
  assert.equal(summary.transfers, 1);

  await ok(act(id, 'HODMT', 'TRANSFER_DECLINE', { text: 'The printer is the main issue' }));
  assert.equal(await view(id, 'HODMT'), 404, 'a declined transfer leaves it with IT');
  await ok(act(id, 'HODIT', 'TRANSFER_REQUEST', { departmentId: ids.maint, text: 'AC first' }));
  const accepted = await ok(act(id, 'HODMT', 'TRANSFER_ACCEPT'));
  assert.equal(accepted.status, 'ASSIGNED');
  assert.equal(accepted.department.name, 'Maintenance');
  assert.equal(accepted.hod.name, 'Maintenance Head');
  assert.equal(await view(id, 'HODIT'), 404);
  const example = await RoutingExample.findOne({ ticket: id }).lean();
  assert.equal(example.source, 'TRANSFER');
  assert.equal(String(example.department), ids.maint);
});

test('a restricted ticket is read only by its department', { skip }, async () => {
  const { _id: id } = await submit('My salary for November was paid short');
  ids.restricted = id;
  const hrView = await view(id, 'HODHR');
  assert.equal(hrView.restricted, true);
  assert.match(hrView.description, /salary/);

  const adminView = await view(id, 'ADMIN1');
  assert.equal(adminView.masked, true);
  assert.equal(adminView.description, RESTRICTED_TEXT);
  assert.deepEqual(adminView.routingInfo.candidates, []);
  assert.deepEqual(adminView.actions, []);
  assert.equal((await act(id, 'ADMIN1', 'NOTE', { text: 'Looking' })).status, 403);
  const rows = await ok(api.call('GET', '/tickets?scope=queue&view=all', { token: tokens.ADMIN1 }));
  assert.equal(rows.find((t) => t._id === id).description, RESTRICTED_TEXT);
  assert.equal(await view(id, 'HODIT'), 404);

  await ok(act(id, 'HODHR', 'NOTE', { text: 'Checking the November register' }));
  assert.deepEqual((await view(id, 'ADMIN1')).messages, []);
  const review = await api.call('POST', `/routing/review/${id}`, {
    token: tokens.ADMIN1,
    body: { departmentId: ids.hr },
  });
  assert.equal(review.status, 404, 'restricted tickets stay out of routing review');
  assert.equal(await RoutingExample.countDocuments({ ticket: id }), 0);
});

test('missed targets escalate once per level', { skip }, async () => {
  const { _id: id } = await submit('The printer in the pharmacy is not printing labels');
  const past = new Date(Date.now() - HOUR);
  await Ticket.updateOne({ _id: id }, { $set: { 'sla.responseDueAt': past } });
  let sweep = await runSlaSweep();
  assert.equal(sweep.escalated, 1);
  assert.equal((await runSlaSweep()).escalated, 0, 'not escalated twice');
  let head = await view(id, 'HODIT');
  assert.equal(head.sla.escalationLevel, 1);
  assert.equal(head.sla.responseOverdue, true);
  const summary = await ok(api.call('GET', '/tickets/queue-summary', { token: tokens.HODIT }));
  assert.equal(summary.escalated, 1);
  assert.equal(summary.overdue, 1);
  const overdue = await ok(
    api.call('GET', '/tickets?scope=queue&view=overdue', { token: tokens.HODIT }),
  );
  assert.deepEqual(
    overdue.map((t) => t._id),
    [id],
  );

  await Ticket.updateOne({ _id: id }, { $set: { 'sla.resolutionDueAt': past } });
  sweep = await runSlaSweep();
  assert.equal(sweep.escalated, 1);
  head = await view(id, 'HODIT');
  assert.equal(head.sla.escalationLevel, 2);
  assert.deepEqual(
    head.events.filter((e) => e.action === 'ESCALATED').map((e) => [e.from, e.to, e.internal]),
    [
      ['0', '1', true],
      ['1', '2', true],
    ],
  );
  assert.ok(!(await view(id, 'EMP1')).events.some((e) => e.action === 'ESCALATED'));
});

test('resolved tickets close by themselves only once the policy says so', { skip }, async () => {
  const { _id: id } = await submit('Printer not printing in the outpatient block');
  await ok(act(id, 'HODIT', 'RESOLVE', { text: 'Reset the print spooler' }));
  await Ticket.updateOne(
    { _id: id },
    { $set: { resolvedAt: new Date(Date.now() - 4 * 24 * HOUR) } },
  );
  assert.equal((await runSlaSweep()).autoClosed, 0, 'off by default');

  const policy = { autoCloseResolvedAfterDays: 3 };
  const noReason = await api.call('PUT', '/sla/policy', { token: tokens.ADMIN1, body: { policy } });
  assert.equal(noReason.status, 400);
  assert.equal(
    (await api.call('PUT', '/sla/policy', { token: tokens.HODIT, body: { policy, reason: 'x' } }))
      .status,
    403,
  );
  const saved = await ok(
    api.call('PUT', '/sla/policy', {
      token: tokens.ADMIN1,
      body: { policy, reason: 'Approved by the quality committee' },
    }),
  );
  assert.equal(saved.policy.autoCloseResolvedAfterDays, 3);
  assert.ok(await AuditEvent.exists({ action: 'SLA_POLICY_UPDATED' }));

  assert.equal((await runSlaSweep()).autoClosed, 1);
  const closed = await view(id, 'EMP1');
  assert.equal(closed.status, 'CLOSED');
  const event = closed.events.at(-1);
  assert.equal(event.action, 'AUTO_CLOSED');
  assert.match(event.note, /3 days/);
});

test(
  'departments keep their own service hours and categories their own targets',
  { skip },
  async () => {
    const patch = (path, body) => api.call('PATCH', path, { token: tokens.ADMIN1, body });
    const bad = await patch(`/departments/${ids.maint}`, {
      businessHours: { days: [1], start: '18:00', end: '09:00' },
    });
    assert.equal(bad.status, 400);
    const hours = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' };
    const saved = await patch(`/departments/${ids.maint}`, { businessHours: hours });
    assert.equal(saved.status, 200);
    assert.deepEqual((await Department.findById(ids.maint).lean()).businessHours, hours);

    const category = await Category.findOne({ code: 'AC' });
    const short = await patch(`/categories/${category.id}`, {
      sla: { responseMinutes: 60, resolutionMinutes: 30 },
    });
    assert.equal(short.status, 400);
    const updated = await patch(`/categories/${category.id}`, {
      restricted: false,
      sla: { responseMinutes: 15, resolutionMinutes: 120 },
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.data.sla, { responseMinutes: 15, resolutionMinutes: 120 });
  },
);
