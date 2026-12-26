import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addBusinessMinutes,
  ALWAYS,
  businessMinutesBetween,
  isValidHours,
} from '../src/sla/clock.js';
import { cleanSlaPolicy, DEFAULT_SLA_POLICY, targetsFor } from '../src/sla/policy.js';
import { relationTo } from '../src/tickets/access.js';
import { allowedActions } from '../src/tickets/workflow.js';

// India time; 3 Dec 2026 is a Thursday, 6 Dec a Sunday.
const ist = (local) => new Date(`${local}:00+05:30`);
const MON_SAT = { days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '20:00' };

test('working minutes skip nights, Sundays and time before opening', () => {
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-03T10:00'), 90, MON_SAT),
    ist('2026-12-03T11:30'),
  );
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-03T07:00'), 30, MON_SAT),
    ist('2026-12-03T08:30'),
  );
  // Saturday evening: 30 minutes left that day, Sunday closed, the rest on Monday morning.
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-05T19:30'), 60, MON_SAT),
    ist('2026-12-07T08:30'),
  );
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-06T10:00'), 30, MON_SAT),
    ist('2026-12-07T08:30'),
  );
  // A full working day is 12 hours.
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-03T08:00'), 720, MON_SAT),
    ist('2026-12-03T20:00'),
  );
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-03T08:00'), 721, MON_SAT),
    ist('2026-12-04T08:01'),
  );
  assert.deepEqual(
    addBusinessMinutes(ist('2026-12-06T23:00'), 90, ALWAYS),
    ist('2026-12-07T00:30'),
  );
});

test('time waited counts only working minutes', () => {
  assert.equal(
    businessMinutesBetween(ist('2026-12-05T19:00'), ist('2026-12-07T09:00'), MON_SAT),
    120,
  );
  assert.equal(
    businessMinutesBetween(ist('2026-12-06T09:00'), ist('2026-12-06T18:00'), MON_SAT),
    0,
  );
  assert.equal(
    businessMinutesBetween(ist('2026-12-07T09:00'), ist('2026-12-07T08:00'), MON_SAT),
    0,
  );
  assert.equal(
    businessMinutesBetween(ist('2026-12-06T09:00'), ist('2026-12-06T18:00'), ALWAYS),
    540,
  );
  const allDay = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
  assert.equal(
    businessMinutesBetween(ist('2026-12-06T22:00'), ist('2026-12-07T02:00'), allDay),
    240,
  );
});

test('working hours must leave some working time each week', () => {
  assert.equal(isValidHours(MON_SAT), true);
  assert.equal(isValidHours(ALWAYS), true);
  assert.equal(isValidHours({ days: [], start: '08:00', end: '20:00' }), false);
  assert.equal(isValidHours({ days: [1], start: '20:00', end: '08:00' }), false);
  assert.equal(isValidHours({ days: [1], start: '8:00', end: '20:00' }), false);
  assert.equal(isValidHours({ days: [7], start: '08:00', end: '20:00' }), false);
  assert.equal(isValidHours(undefined), false);
});

test('a category override sets normal targets; urgent work never waits longer', () => {
  const policy = DEFAULT_SLA_POLICY;
  assert.deepEqual(targetsFor({ priority: 'HIGH' }, policy), policy.targets.HIGH);
  const category = { sla: { responseMinutes: 120, resolutionMinutes: 600 } };
  assert.deepEqual(targetsFor({ priority: 'NORMAL', category }, policy), category.sla);
  assert.deepEqual(targetsFor({ priority: 'URGENT', category }, policy), {
    responseMinutes: 30,
    resolutionMinutes: 240,
  });
  const fast = { sla: { responseMinutes: 15, resolutionMinutes: 60 } };
  assert.deepEqual(targetsFor({ priority: 'URGENT', category: fast }, policy), fast.sla);
  assert.deepEqual(
    targetsFor({ priority: 'NORMAL', category: { sla: {} } }, policy),
    policy.targets.NORMAL,
  );
});

test('the SLA policy is validated before it is saved', () => {
  const next = cleanSlaPolicy({ autoCloseResolvedAfterDays: 5, reopenWindowDays: 3 });
  assert.equal(next.autoCloseResolvedAfterDays, 5);
  assert.equal(next.reopenWindowDays, 3);
  assert.deepEqual(next.targets, DEFAULT_SLA_POLICY.targets);
  assert.equal(
    cleanSlaPolicy({ autoCloseResolvedAfterDays: null }).autoCloseResolvedAfterDays,
    null,
  );
  assert.throws(() => cleanSlaPolicy({ autoCloseResolvedAfterDays: 0 }), /1–60 days/);
  assert.throws(
    () =>
      cleanSlaPolicy({
        targets: {
          ...DEFAULT_SLA_POLICY.targets,
          HIGH: { responseMinutes: 60, resolutionMinutes: 30 },
        },
      }),
    /must not be shorter/,
  );
  assert.throws(
    () => cleanSlaPolicy({ defaultHours: { days: [1], start: '10:00', end: '09:00' } }),
    /Default working hours/,
  );
});

// ---- Who may do what ----
// There are no HoDs: a ticket waits in its department's queue, everyone on the department's staff
// sees it, and any of them picks it up and works on it.
const people = {
  requester: { _id: 'u-req', role: 'EMPLOYEE' },
  staff: { _id: 'u-staff', role: 'EMPLOYEE' },
  colleague: { _id: 'u-colleague', role: 'EMPLOYEE' },
  maint: { _id: 'u-maint', role: 'EMPLOYEE' },
  outsider: { _id: 'u-out', role: 'EMPLOYEE' },
  admin: { _id: 'u-admin', role: 'ADMIN' },
};
// Department staff: everyone in each service department's HR departments.
const members = {
  'u-staff': new Set(['d-it']),
  'u-colleague': new Set(['d-it']),
  'u-maint': new Set(['d-maint']),
};
const ticket = (fields = {}) => ({
  requester: 'u-req',
  department: 'd-it',
  assignee: 'u-staff',
  status: 'IN_PROGRESS',
  ...fields,
});
const relation = (t, who) => {
  const id = people[who]._id;
  return relationTo(t, people[who], members[id] ?? new Set());
};
const NOW = ist('2026-12-03T12:00');
const actions = (t, who) => allowedActions(t, relation(t, who), { now: NOW, reopenWindowDays: 7 });

test('each person sees only their part of the ticket', () => {
  const t = ticket();
  assert.equal(relation(t, 'requester').canRead, true);
  assert.equal(relation(t, 'staff').staff, true, 'whoever picked it up works on it');
  assert.equal(relation(t, 'colleague').canRead, true, 'the whole department sees it');
  assert.equal(relation(t, 'colleague').staff, false);
  assert.equal(relation(t, 'maint').canRead, false, 'another department gets nothing');
  assert.equal(relation(t, 'outsider').canRead, false);
  assert.equal(relation(t, 'admin').staff, true);

  const restricted = ticket({ restricted: true });
  const admin = relation(restricted, 'admin');
  assert.equal(admin.canRead, true);
  assert.equal(admin.masked, true, 'an uninvolved admin sees routing data only');
  assert.equal(admin.staff, false);
  assert.equal(relation(restricted, 'colleague').masked, false);
  assert.equal(relation(restricted, 'maint').canRead, false);

  const incoming = ticket({ transfer: { status: 'PENDING', toDepartment: 'd-maint' } });
  assert.equal(relation(incoming, 'maint').transferTarget, true);
  assert.equal(relation(incoming, 'maint').staff, false);
});

test('there is no assign action: the department picks tickets up', () => {
  const unpicked = ticket({ assignee: undefined, status: 'ASSIGNED' });
  for (const who of Object.keys(people))
    assert.ok(!actions(unpicked, who).includes('ASSIGN'), `${who} cannot assign`);
  assert.deepEqual(actions(unpicked, 'requester'), ['ADD_INFO', 'CANCEL']);
});

test('the workflow offers each person only the actions they may take now', () => {
  // Whoever picked it up does the work, may hand it back, re-prioritise, ask for a transfer or
  // cancel a ticket raised by mistake.
  assert.deepEqual(actions(ticket(), 'staff'), [
    'RELEASE',
    'NOTE',
    'REPLY',
    'REQUEST_INFO',
    'RESOLVE',
    'PRIORITY',
    'TRANSFER_REQUEST',
    'CANCEL',
  ]);
  assert.ok(!actions(ticket({ status: 'RESOLVED' }), 'staff').includes('CANCEL'));
  assert.deepEqual(actions(ticket(), 'maint'), []);

  const waiting = ticket({ status: 'INFO_REQUESTED' });
  assert.ok(actions(waiting, 'requester').includes('ADD_INFO'));
  assert.ok(!actions(waiting, 'staff').includes('REQUEST_INFO'));

  const resolved = ticket({ status: 'RESOLVED' });
  assert.deepEqual(actions(resolved, 'requester'), ['ADD_INFO', 'CONFIRM', 'REOPEN']);
  assert.ok(!actions(resolved, 'staff').includes('RESOLVE'));

  const recent = ticket({ status: 'CLOSED', closedAt: ist('2026-11-30T12:00') });
  assert.deepEqual(actions(recent, 'requester'), ['REOPEN']);
  const old = ticket({ status: 'CLOSED', closedAt: ist('2026-11-20T12:00') });
  assert.deepEqual(actions(old, 'requester'), [], 'past the reopen window');
  assert.ok(actions(old, 'admin').includes('REOPEN'));
  assert.deepEqual(actions(ticket({ status: 'CANCELLED' }), 'requester'), []);
});

test("the department's staff see all its tickets and any of them can pick one up", () => {
  const unpicked = ticket({ assignee: undefined, status: 'ASSIGNED' });
  const colleague = relation(unpicked, 'colleague');
  assert.equal(colleague.canRead, true);
  assert.equal(colleague.member, true);
  assert.equal(colleague.staff, false, 'not working on it until picked up');
  assert.deepEqual(actions(unpicked, 'colleague'), [
    'TAKE',
    'NOTE',
    'PRIORITY',
    'TRANSFER_REQUEST',
    'CANCEL',
  ]);
  assert.deepEqual(actions(unpicked, 'maint'), [], 'other departments see nothing');

  // Once someone has it, the others can still read it and add notes, but not take it over.
  assert.deepEqual(actions(ticket(), 'colleague'), ['NOTE']);
  assert.deepEqual(actions(ticket({ assignee: undefined, status: 'RESOLVED' }), 'colleague'), [
    'NOTE',
    'PRIORITY',
  ]);
  assert.deepEqual(
    actions(ticket({ assignee: undefined, status: 'TRIAGE', department: undefined }), 'colleague'),
    [],
  );
});

test('transfers are decided by the receiving department, and restricted work is masked', () => {
  const pending = ticket({ transfer: { status: 'PENDING', toDepartment: 'd-maint' } });
  assert.deepEqual(actions(pending, 'maint'), ['TRANSFER_ACCEPT', 'TRANSFER_DECLINE']);
  const staff = actions(pending, 'staff');
  assert.ok(staff.includes('TRANSFER_WITHDRAW'));
  assert.ok(!staff.includes('TRANSFER_REQUEST'), 'one transfer at a time');

  const restricted = ticket({ restricted: true });
  assert.deepEqual(actions(restricted, 'admin'), [], 'a masked admin cannot act on the work');
  assert.ok(actions(ticket(), 'admin').includes('CANCEL'));
});
