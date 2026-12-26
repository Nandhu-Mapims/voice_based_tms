// Phase 6 acceptance scenarios through the HTTP API against a real MongoDB: the pilot path from
// submission to closure, picked up by the department's staff (there are no HoDs and no assigning),
// with information requests and a reopen; department isolation;
// transfers; restricted tickets; internal notes; SLA escalation and the approved auto-close;
// department staff from a linked HR department who see every ticket and pick one up.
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
  // The HR department IT's staff belong to; linked to the IT service department in a test below.
  const itHome = await Department.create({ name: 'Information Technology', code: 'ITHOME' });
  // The clocks run around the clock in IT so the due times below do not depend on the hour.
  const it = await Department.create({
    name: 'IT',
    code: 'IT',
    receivesTickets: true,
    businessHours: { always: true },
  });
  const maint = await Department.create({
    name: 'Maintenance',
    code: 'MAINT',
    receivesTickets: true,
  });
  const hr = await Department.create({ name: 'HR', code: 'HR', receivesTickets: true });
  // Each department's staff are the employees whose home department it is.
  await account('ITA', 'IT Staff A', 'EMPLOYEE', it._id);
  await account('MTA', 'Maintenance Staff', 'EMPLOYEE', maint._id);
  await account('HRA', 'HR Staff', 'EMPLOYEE', hr._id);
  await account('TECH1', 'IT Technician', 'EMPLOYEE', it._id);
  await account('TECH2', 'IT Engineer', 'EMPLOYEE', itHome._id);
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
  Object.assign(ids, { it: it.id, maint: maint.id, hr: hr.id, itHome: itHome.id });
  for (const id of ['ITA', 'MTA', 'HRA', 'TECH1', 'TECH2', 'EMP1', 'ADMIN1'])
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

test('the pilot path: picked up, a question, a rejected fix and closure', { skip }, async () => {
  const created = await submit('The printer in the nursing station is not printing');
  ids.pilot = created._id;
  const id = ids.pilot;
  assert.equal(created.status, 'ASSIGNED');

  const asStaff = await view(id, 'ITA');
  assert.ok(asStaff.sla.responseDueAt, 'the clocks start when IT receives the ticket');
  const firstDue = new Date(asStaff.sla.responseDueAt);
  const asRequester = await view(id, 'EMP1');
  assert.equal(asRequester.sla, undefined);
  assert.equal(asRequester.priority, asStaff.priority, 'the requester sees the priority too');

  // A priority change needs a reason, is recorded with old and new value, and moves the due time.
  assert.equal((await act(id, 'ITA', 'PRIORITY', { priority: 'URGENT' })).status, 400);
  const urgent = await ok(
    act(id, 'ITA', 'PRIORITY', { priority: 'URGENT', text: 'Discharge summaries waiting' }),
  );
  assert.equal(urgent.priority, 'URGENT');
  assert.ok(new Date(urgent.sla.responseDueAt) < firstDue);
  const change = urgent.events.find((e) => e.action === 'PRIORITY_CHANGED');
  assert.deepEqual([change.from, change.to, change.by], ['NORMAL', 'URGENT', 'IT Staff A']);

  // Nobody assigns tickets: a member of the department's staff picks it up, and work starts.
  assert.equal((await act(id, 'ITA', 'ASSIGN', { assigneeId: 'x' })).status, 400);
  const started = await ok(act(id, 'TECH1', 'TAKE'));
  assert.equal(started.status, 'IN_PROGRESS');
  assert.equal((await api.call('GET', '/me', { token: tokens.TECH1 })).data.assignedOpen, 1);
  const techQueue = await ok(
    api.call('GET', '/tickets?scope=queue&view=mine', { token: tokens.TECH1 }),
  );
  assert.deepEqual(
    techQueue.map((t) => t._id),
    [id],
  );
  assert.deepEqual((await view(id, 'ITA')).actions, ['NOTE'], 'the others can only add notes');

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

  const internal = await view(id, 'ITA');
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
  assert.equal(await view(ids.pilot, 'MTA'), 404);
  assert.equal((await act(ids.pilot, 'MTA', 'NOTE', { text: 'Hello there' })).status, 404);
  const queue = await ok(api.call('GET', '/tickets?scope=queue&view=all', { token: tokens.MTA }));
  assert.ok(!queue.some((t) => t._id === ids.pilot));
});

test(
  "a transfer waits for the receiving department's staff, who may decline or accept it",
  { skip },
  async () => {
    // Routed to IT by the printer; IT finds the real problem is the room's air conditioning.
    const { _id: id, status } = await submit('Printer not printing and the room is too warm today');
    assert.equal(status, 'ASSIGNED');
    const targets = await ok(
      api.call('GET', `/tickets/${id}/transfer-targets`, { token: tokens.ITA }),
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
      (await act(id, 'ITA', 'TRANSFER_REQUEST', { departmentId: ids.maint })).status,
      400,
    );
    const asked = await ok(
      act(id, 'ITA', 'TRANSFER_REQUEST', { departmentId: ids.maint, text: 'Room temperature: AC' }),
    );
    assert.equal(asked.transfer.status, 'PENDING');
    assert.equal((await view(id, 'EMP1')).transfer, undefined, 'the requester is not told yet');

    const incoming = await view(id, 'MTA');
    assert.deepEqual(incoming.actions, ['TRANSFER_ACCEPT', 'TRANSFER_DECLINE']);
    const summary = await ok(api.call('GET', '/tickets/queue-summary', { token: tokens.MTA }));
    assert.equal(summary.transfers, 1);

    await ok(act(id, 'MTA', 'TRANSFER_DECLINE', { text: 'The printer is the main issue' }));
    assert.equal(await view(id, 'MTA'), 404, 'a declined transfer leaves it with IT');
    await ok(act(id, 'ITA', 'TRANSFER_REQUEST', { departmentId: ids.maint, text: 'AC first' }));
    const accepted = await ok(act(id, 'MTA', 'TRANSFER_ACCEPT'));
    assert.equal(accepted.status, 'ASSIGNED');
    assert.equal(accepted.department.name, 'Maintenance');
    assert.equal(accepted.assignee ?? null, null, "it waits in Maintenance's queue");
    assert.equal(await view(id, 'ITA'), 404);
    const example = await RoutingExample.findOne({ ticket: id }).lean();
    assert.equal(example.source, 'TRANSFER');
    assert.equal(String(example.department), ids.maint);
  },
);

test('internal notes never reach whoever raised the ticket, staff included', { skip }, async () => {
  // An IT technician reports a fault in their own department; a colleague writes a note.
  const own = await submit('The printer near the IT desk is not printing', tokens.TECH1);
  assert.equal(own.department?.name, 'IT');
  await ok(act(own._id, 'ITA', 'NOTE', { text: 'Toner ordered from stores' }));
  await ok(act(own._id, 'ADMIN1', 'NOTE', { text: 'Vendor visit on Monday' }));

  const colleague = await view(own._id, 'ITA');
  assert.deepEqual(
    colleague.messages.filter((m) => m.kind === 'NOTE').map((m) => m.body),
    ['Toner ordered from stores', 'Vendor visit on Monday'],
  );
  const submitter = await view(own._id, 'TECH1');
  assert.equal(submitter.messages.filter((m) => m.internal).length, 0);
  assert.ok(!JSON.stringify(submitter).includes('Toner ordered'));
});

test('a restricted ticket is read only by its department', { skip }, async () => {
  const { _id: id } = await submit('My salary for November was paid short');
  ids.restricted = id;
  const hrView = await view(id, 'HRA');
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
  assert.equal(await view(id, 'ITA'), 404);

  await ok(act(id, 'HRA', 'NOTE', { text: 'Checking the November register' }));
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
  let head = await view(id, 'ITA');
  assert.equal(head.sla.escalationLevel, 1);
  assert.equal(head.sla.responseOverdue, true);
  const summary = await ok(api.call('GET', '/tickets/queue-summary', { token: tokens.ITA }));
  assert.equal(summary.escalated, 1);
  assert.equal(summary.overdue, 1);
  const overdue = await ok(
    api.call('GET', '/tickets?scope=queue&view=overdue', { token: tokens.ITA }),
  );
  assert.deepEqual(
    overdue.map((t) => t._id),
    [id],
  );

  await Ticket.updateOne({ _id: id }, { $set: { 'sla.resolutionDueAt': past } });
  sweep = await runSlaSweep();
  assert.equal(sweep.escalated, 1);
  head = await view(id, 'ITA');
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
  await ok(act(id, 'ITA', 'TAKE'));
  await ok(act(id, 'ITA', 'RESOLVE', { text: 'Reset the print spooler' }));
  await Ticket.updateOne(
    { _id: id },
    { $set: { resolvedAt: new Date(Date.now() - 4 * 24 * HOUR) } },
  );
  assert.equal((await runSlaSweep()).autoClosed, 0, 'off by default');

  const policy = { autoCloseResolvedAfterDays: 3 };
  const noReason = await api.call('PUT', '/sla/policy', { token: tokens.ADMIN1, body: { policy } });
  assert.equal(noReason.status, 400);
  assert.equal(
    (await api.call('PUT', '/sla/policy', { token: tokens.ITA, body: { policy, reason: 'x' } }))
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

test(
  "every member of the department's staff sees its tickets, and any of them can pick one up",
  { skip },
  async () => {
    const created = await submit('The printer near the pharmacy counter is not printing');
    const id = created._id;
    const queue = async (who, view) =>
      (await api.call('GET', `/tickets?scope=queue&view=${view}`, { token: tokens[who] })).data;
    const me = async (who) => (await api.call('GET', '/me', { token: tokens[who] })).data;

    // Not linked yet: the engineer's HR department is not IT's staff.
    assert.equal(await view(id, 'TECH2'), 404);
    assert.equal((await me('TECH2')).departmentStaff, false);
    const linked = await api.call('PATCH', `/departments/${ids.it}`, {
      token: tokens.ADMIN1,
      body: { staffDepartments: [ids.itHome] },
    });
    assert.equal(linked.status, 200, JSON.stringify(linked.data));
    const audit = await AuditEvent.findOne({ action: 'DEPARTMENT_UPDATED', entityId: ids.it })
      .sort({ at: -1 })
      .lean();
    assert.deepEqual(audit.changes.staffDepartments, { from: [], to: [ids.itHome] });
    assert.equal(
      (
        await api.call('PATCH', `/departments/${ids.it}`, {
          token: tokens.ADMIN1,
          body: { staffDepartments: ['000000000000000000000000'] },
        })
      ).status,
      400,
    );

    // Now every IT staff member sees it, unpicked, with the department's working view.
    assert.equal((await me('TECH2')).departmentStaff, true);
    for (const who of ['TECH1', 'TECH2']) {
      assert.ok(
        (await queue(who, 'unpicked')).some((t) => t._id === id),
        who,
      );
      const detail = await view(id, who);
      assert.deepEqual(
        detail.actions,
        ['TAKE', 'NOTE', 'PRIORITY', 'TRANSFER_REQUEST', 'CANCEL'],
        who,
      );
      assert.ok(detail.sla, 'staff see the clocks');
    }
    assert.equal(await view(id, 'MTA'), 404, 'another department sees nothing');

    // The engineer picks it up: it is theirs and work has started; the others can no longer take it.
    const picked = await ok(act(id, 'TECH2', 'TAKE'));
    assert.equal(picked.status, 'IN_PROGRESS');
    assert.equal(picked.assignee.name, 'IT Engineer');
    assert.ok(picked.sla.firstResponseAt, 'picking it up answers the response target');
    assert.ok(picked.actions.includes('RESOLVE'));
    assert.equal((await act(id, 'TECH1', 'TAKE')).status, 403);
    assert.deepEqual((await view(id, 'TECH1')).actions, ['NOTE']);
    await ok(act(id, 'TECH1', 'NOTE', { text: 'Same printer jammed last week' }));
    assert.ok((await queue('TECH2', 'mine')).some((t) => t._id === id));
    const requester = await view(id, 'EMP1');
    assert.equal(requester.status, 'IN_PROGRESS');
    assert.ok(!requester.events.some((e) => e.note?.includes('Picked up')), 'internal to staff');

    // Handed back, anyone can pick it up again; then it is resolved by whoever has it.
    const released = await ok(act(id, 'TECH2', 'RELEASE'));
    assert.equal(released.assignee ?? null, null);
    assert.ok((await queue('TECH1', 'unpicked')).some((t) => t._id === id));
    await ok(act(id, 'TECH1', 'TAKE'));
    const resolved = await ok(act(id, 'TECH1', 'RESOLVE', { text: 'Cleared the paper jam' }));
    assert.equal(resolved.status, 'RESOLVED');
    const history = (await view(id, 'ITA')).events.filter((e) => e.action === 'ASSIGNEE_CHANGED');
    assert.deepEqual(
      history.map((e) => e.note),
      ['Picked up by IT Engineer', 'Handed back to the department', 'Picked up by IT Technician'],
    );
  },
);
