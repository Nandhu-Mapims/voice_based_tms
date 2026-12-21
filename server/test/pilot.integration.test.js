// Phase 10 pilot tooling against a real MongoDB: the employee's rating when confirming a fix, the
// "tickets nobody is working on" check behind the pilot gate, and the pilot report.
// Skipped unless TEST_MONGO_URI is set. Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { Category, Department, Employee, Ticket } from '../src/models.js';
import { pilotMarkdown, pilotReport } from '../src/pilot/report.js';
import { RESTRICTED_TEXT } from '../src/tickets/detail.js';
import { TRIAGE_WAIT_HOURS, unownedTickets } from '../src/tickets/unowned.js';
import { skipWithoutMongo as skip, startTestApi } from './support.js';

let api;
const tokens = {};
const ids = {};
const HOUR = 60 * 60 * 1000;

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingMode: 'AUTO' });
  const account = (employeeId, name, role, department) =>
    api.createAccount({ employeeId, name, role, department });
  const it = await Department.create({
    name: 'IT',
    code: 'IT',
    receivesTickets: true,
    businessHours: { always: true },
  });
  const hr = await Department.create({ name: 'HR', code: 'HR', receivesTickets: true });
  const lab = await Department.create({ name: 'Lab', code: 'LAB', receivesTickets: true });
  await Category.create([
    { code: 'IT-EQ', name: 'IT equipment', department: it, keywords: ['printer', 'not printing'] },
    { code: 'PAY', name: 'Payroll', department: hr, keywords: ['salary'], restricted: true },
    { code: 'LAB-EQ', name: 'Lab equipment', department: lab, keywords: ['centrifuge'] },
  ]);
  // Each department's staff: employees whose home department it is.
  await account('PIT', 'IT Staff', 'EMPLOYEE', it._id);
  await account('PHR', 'HR Staff', 'EMPLOYEE', hr._id);
  ids.labStaff = (await account('PLAB', 'Lab Staff', 'EMPLOYEE', lab._id))._id;
  await account('PEMP1', 'Nurse One', 'EMPLOYEE');
  await account('PADMIN', 'Admin', 'ADMIN');
  Object.assign(ids, { it: it.id, hr: hr.id });
  for (const id of ['PIT', 'PHR', 'PEMP1', 'PADMIN']) tokens[id] = await api.login(id);
});
after(async () => {
  if (!skip) await api.close();
});

const submit = async (description) => {
  const result = await api.call('POST', '/tickets', { token: tokens.PEMP1, body: { description } });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
};
const act = (id, who, body) =>
  api.call('POST', `/tickets/${id}/actions`, { token: tokens[who], body });
async function resolve(id, staff) {
  assert.equal((await act(id, staff, { action: 'TAKE' })).status, 200);
  assert.equal((await act(id, staff, { action: 'RESOLVE', text: 'Fixed on site' })).status, 200);
}

test('the employee can rate the fix when closing; the department sees it', { skip }, async () => {
  const ticket = await submit('The printer in ward 3 is not printing');
  assert.equal(ticket.status, 'ASSIGNED');
  await resolve(ticket._id, 'PIT');

  for (const rating of [0, 6, 4.5, '5'])
    assert.equal(
      (await act(ticket._id, 'PEMP1', { action: 'CONFIRM', rating })).status,
      400,
      `rating ${rating}`,
    );
  assert.equal((await Ticket.findById(ticket._id).lean()).status, 'RESOLVED', 'still open');

  const closed = await act(ticket._id, 'PEMP1', {
    action: 'CONFIRM',
    rating: 4,
    text: 'Quick, thank you',
  });
  assert.equal(closed.status, 200, JSON.stringify(closed.data));
  assert.equal(closed.data.status, 'CLOSED');
  assert.equal(closed.data.feedback.rating, 4);
  const staff = await api.call('GET', `/tickets/${ticket._id}`, { token: tokens.PIT });
  assert.deepEqual(
    [staff.data.feedback.rating, staff.data.feedback.comment],
    [4, 'Quick, thank you'],
  );

  // Confirming without a rating still works and stores no feedback.
  const second = await submit('Another printer is not printing in the lab');
  await resolve(second._id, 'PIT');
  const plain = await act(second._id, 'PEMP1', { action: 'CONFIRM' });
  assert.equal(plain.data.status, 'CLOSED');
  assert.equal(plain.data.feedback, null);
});

test('restricted ticket feedback is masked for uninvolved admins', { skip }, async () => {
  const ticket = await submit('My salary for November has not been credited');
  assert.equal(ticket.status, 'ASSIGNED');
  ids.salary = ticket._id;
  await resolve(ticket._id, 'PHR');
  await act(ticket._id, 'PEMP1', { action: 'CONFIRM', rating: 2, text: 'Took a while' });
  const admin = await api.call('GET', `/tickets/${ticket._id}`, { token: tokens.PADMIN });
  assert.equal(admin.data.description, RESTRICTED_TEXT);
  assert.equal(admin.data.feedback, null);
});

test('tickets nobody is working on are listed with the reason', { skip }, async () => {
  assert.equal((await unownedTickets()).total, 0, 'nothing yet');

  // Triage that has waited too long; triage that has just arrived is not listed.
  const old = await submit('Need help with something odd here');
  assert.equal(old.status, 'TRIAGE');
  // createdAt is immutable in Mongoose: change it underneath.
  await Ticket.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(old._id) },
    { $set: { createdAt: new Date(Date.now() - (TRIAGE_WAIT_HOURS + 1) * HOUR) } },
  );
  const fresh = await submit('Something else that nobody can classify');
  assert.equal(fresh.status, 'TRIAGE');

  // An open ticket in a department whose only staff member has left, and one picked up by
  // someone deactivated behind the scenes (not through masters/employees.js, which hands it back).
  const orphan = await submit('The centrifuge in the lab is broken');
  assert.equal(orphan.status, 'ASSIGNED');
  await Employee.updateOne({ _id: ids.labStaff }, { $set: { active: false } });
  const delegated = await submit('The printer at the front desk is not printing');
  const leaver = await api.createAccount({ employeeId: 'PLEAVER', name: 'Left', role: 'EMPLOYEE' });
  await Ticket.updateOne({ _id: delegated._id }, { $set: { assignee: leaver._id } });
  await Employee.updateOne({ _id: leaver._id }, { $set: { active: false } });

  const found = await unownedTickets();
  const reasons = Object.fromEntries(found.tickets.map((t) => [t._id.toString(), t.reason]));
  assert.deepEqual(reasons, {
    [old._id]: 'TRIAGE_WAITING',
    [orphan._id]: 'NO_STAFF',
    [delegated._id]: 'INACTIVE_ASSIGNEE',
  });

  const exceptions = await api.call('GET', '/masters/exceptions', { token: tokens.PADMIN });
  assert.equal(exceptions.data.unowned.total, 3);
  assert.equal(exceptions.data.unowned.tickets[0].number, old.number, 'oldest first');
  ids.unowned = [old.number, orphan.number, delegated.number];
});

test('the pilot report counts the period, misroutes, feedback and the gate', { skip }, async () => {
  const report = await pilotReport({});
  assert.equal(report.totals.opened, 7);
  assert.equal(report.routing.auto, 5);
  assert.equal(report.routing.triage, 2);
  assert.equal(report.feedback.rated, 2);
  assert.equal(report.feedback.average, 3);
  assert.deepEqual(report.feedback.distribution, [0, 1, 0, 1, 0]);
  assert.equal(report.gate.pass, false);
  assert.deepEqual(report.unowned.tickets.map((t) => t.number).sort(), [...ids.unowned].sort());

  const markdown = pilotMarkdown(report);
  assert.match(markdown, /\*\*FAIL\*\*: 3 ticket/);
  assert.match(markdown, /Quick, thank you/);
  assert.doesNotMatch(markdown, /Took a while/, 'restricted comments are not printed');
  assert.match(markdown, /restricted ticket: comment not shown/);
  for (const text of ['printer', 'salary', 'Nurse One', 'PEMP1'])
    assert.doesNotMatch(markdown, new RegExp(text, 'i'), `no ${text} in the report`);

  // An admin moves an automatic assignment: it shows up as a misroute.
  const ticket = await submit('The printer in OPD is not printing');
  const route = await api.call('PATCH', `/tickets/${ticket._id}/route`, {
    token: tokens.PADMIN,
    body: { departmentId: ids.hr, reason: 'Belongs to HR after all' },
  });
  assert.equal(route.status, 200, JSON.stringify(route.data));
  const after = await pilotReport({});
  assert.ok(
    after.routing.misroutes.some((m) => m.number === ticket.number && /admin moved/.test(m.how)),
  );
});
