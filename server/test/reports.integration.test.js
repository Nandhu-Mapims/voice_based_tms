// Phase 8 acceptance scenarios against a real MongoDB: report counts reconcile with ticket
// queries; restricted categories do not leak through figures, filter options or exports; exports
// are audited and carry no issue text; master-data health; settings history and retention;
// level-2 escalation contacts. Skipped unless TEST_MONGO_URI is set. Tests run in order.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AuditEvent, Category, Department, Employee, Notification, Ticket } from '../src/models.js';
import { parseSpreadsheet } from '../src/imports/parse.js';
import { applyRetention } from '../src/settings/retention.js';
import { runSlaSweep } from '../src/sla/jobs.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
const DAY = 24 * 60 * 60 * 1000;
let api;
const tokens = {};
const ids = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingMode: 'AUTO' });
  const account = (employeeId, name, role, department) =>
    api.createAccount({ employeeId, name, role, department });
  const department = (code, name) => Department.create({ code, name, receivesTickets: true });
  const [it, maint, hr] = await Promise.all([
    department('IT', 'IT'),
    department('MAINT', 'Maintenance'),
    department('HR', 'HR'),
  ]);
  // Each department's staff: employees whose home department it is.
  const [itStaff] = await Promise.all([
    account('ITA', 'IT Staff', 'EMPLOYEE', it._id),
    account('MTA', 'Maintenance Staff', 'EMPLOYEE', maint._id),
    account('HRA', 'HR Staff', 'EMPLOYEE', hr._id),
  ]);
  const [, , payroll] = await Category.create([
    { code: 'IT-EQ', name: 'IT equipment', department: it, keywords: ['printer'] },
    { code: 'AC', name: 'Air conditioning', department: maint, keywords: ['ac', 'not cooling'] },
    { code: 'PAYROLL', name: 'Payroll', department: hr, keywords: ['salary'], restricted: true },
  ]);
  await account('EMP1', 'Nurse One', 'EMPLOYEE');
  await account('ADMIN1', 'Admin', 'ADMIN');
  Object.assign(ids, {
    it: it.id,
    maint: maint.id,
    hr: hr.id,
    payroll: payroll.id,
    itStaff: itStaff.id,
  });
  for (const id of ['ITA', 'MTA', 'HRA', 'EMP1', 'ADMIN1']) tokens[id] = await api.login(id);
});
after(async () => {
  if (!skip) await api.close();
});

const ok = async (promise, status = 200) => {
  const result = await promise;
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
};
const submit = (description, location) =>
  ok(api.call('POST', '/tickets', { token: tokens.EMP1, body: { description, location } }), 201);
const act = (id, who, action, fields = {}) =>
  ok(
    api.call('POST', `/tickets/${id}/actions`, { token: tokens[who], body: { action, ...fields } }),
  );
const query = (params) => new URLSearchParams(params).toString();
const summary = (who, params = {}) =>
  ok(api.call('GET', `/reports/summary?${query(params)}`, { token: tokens[who] }));
const listed = (who, params = {}) =>
  ok(api.call('GET', `/reports/tickets?${query(params)}`, { token: tokens[who] }));

test('setting up: tickets in three departments, one restricted', { skip }, async () => {
  const closed = await submit('The printer in the nursing station is not printing', 'Ward 3');
  await act(closed._id, 'ITA', 'TAKE');
  await act(closed._id, 'ITA', 'RESOLVE', { text: 'Replaced the toner' });
  await act(closed._id, 'EMP1', 'CONFIRM');
  const reopened = await submit('Printer jams on every page');
  await act(reopened._id, 'ITA', 'TAKE');
  await act(reopened._id, 'ITA', 'RESOLVE', { text: 'Cleaned the rollers' });
  await act(reopened._id, 'EMP1', 'REOPEN', { text: 'Still jamming' });
  const voice = await submit('Printer offline', '=HYPERLINK("http://x")');
  await Ticket.updateOne({ _id: voice._id }, { $set: { source: 'VOICE' } });
  const overdue = await submit('AC in the ICU is not cooling');
  await Ticket.updateOne(
    { _id: overdue._id },
    {
      $set: {
        'sla.responseDueAt': new Date(Date.now() - 2 * DAY),
        'sla.resolutionDueAt': new Date(Date.now() - DAY),
      },
    },
  );
  const salary = await submit('My salary for November was paid short');
  const old = await submit('Printer cable missing');
  // Through the driver: Mongoose keeps createdAt immutable.
  await Ticket.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(old._id) },
    { $set: { createdAt: new Date(Date.now() - 60 * DAY) } },
  );
  Object.assign(ids, {
    closed: closed._id,
    reopened: reopened._id,
    voice: voice._id,
    overdue: overdue._id,
    salary: salary._id,
    old: old._id,
  });
  const restricted = await Ticket.findById(salary._id).lean();
  assert.equal(restricted.restricted, true);
  assert.equal(String(restricted.department), ids.hr);
});

test('reports are for department staff and admins only', { skip }, async () => {
  assert.equal((await api.call('GET', '/reports/summary', { token: tokens.EMP1 })).status, 403);
  assert.equal((await api.call('GET', '/reports/export', { token: tokens.EMP1 })).status, 403);
  assert.equal((await api.call('GET', '/reports/summary')).status, 401);
  assert.equal(
    (await api.call('GET', '/reports/summary?from=2026-13-01', { token: tokens.ADMIN1 })).status,
    400,
  );
});

test(
  'admin figures reconcile with ticket queries and leave restricted tickets out',
  {
    skip,
  },
  async () => {
    const report = await summary('ADMIN1');
    const from = new Date(`${report.filters.from}T00:00:00+05:30`);
    const expected = await Ticket.countDocuments({
      createdAt: { $gte: from },
      restricted: { $ne: true },
    });
    assert.equal(report.totals.opened, 4);
    assert.equal(report.totals.opened, expected);
    assert.equal((await listed('ADMIN1')).total, report.totals.opened);
    assert.equal(
      report.days.reduce((sum, d) => sum + d.opened, 0),
      report.totals.opened,
    );
    assert.equal(report.totals.closed, 1);
    assert.equal(report.totals.voice, 1);
    assert.deepEqual(report.totals.reopen, { reopened: 1, resolved: 2, rate: 50 });
    assert.equal(report.totals.sla.overdue, 1);
    assert.equal(report.totals.sla.resolutionMissed, 1);
    assert.equal(report.totals.routing.auto, 4);
    assert.ok(report.totals.firstResponseHours >= 0);
    // The backlog is "open now", whatever the dates: the old ticket counts, the closed one not.
    assert.equal(report.backlog.open, 4);
    assert.equal(
      report.backlog.ages.reduce((sum, b) => sum + b.n, 0),
      report.backlog.open,
    );

    const departments = report.byDepartment.map((row) => row.department.name).sort();
    assert.deepEqual(departments, ['IT', 'Maintenance']);
    assert.ok(!report.topCategories.some((row) => row.category?.name === 'Payroll'));
    assert.ok(!JSON.stringify(report).includes('salary'));

    // Asking for the restricted category or department directly shows nothing either.
    assert.equal((await summary('ADMIN1', { category: ids.payroll })).totals.opened, 0);
    assert.equal((await summary('ADMIN1', { department: ids.hr })).totals.opened, 0);
    assert.equal((await summary('ADMIN1', { department: ids.hr })).backlog.open, 0);
    const options = await ok(api.call('GET', '/reports/options', { token: tokens.ADMIN1 }));
    assert.ok(!options.categories.some((c) => c.code === 'PAYROLL'));
  },
);

test('each filter narrows the figures and the ticket list alike', { skip }, async () => {
  const cases = [
    [{ department: ids.maint }, 1],
    [{ sla: 'OVERDUE' }, 1],
    [{ sla: 'MISSED' }, 1],
    [{ sla: 'MET' }, 1],
    [{ status: 'CLOSED' }, 1],
    [{ status: 'OPEN' }, 3],
    [{ source: 'VOICE' }, 1],
    [{ location: 'ward' }, 1],
    [{ from: '2020-01-01', to: '2020-12-31' }, 0],
  ];
  for (const [params, n] of cases) {
    const report = await summary('ADMIN1', params);
    const list = await listed('ADMIN1', params);
    assert.equal(report.totals.opened, n, JSON.stringify(params));
    assert.equal(list.total, n, JSON.stringify(params));
  }
  const [row] = (await listed('ADMIN1', { sla: 'OVERDUE' })).rows;
  assert.equal(String(row._id), String(ids.overdue));
  assert.equal(row.resolutionMissed, true);
  assert.equal(row.description, undefined);
});

test(
  "a department's staff see only their departments, restricted tickets included",
  {
    skip,
  },
  async () => {
    const hr = await summary('HRA');
    assert.equal(hr.totals.opened, 1);
    assert.equal(hr.byDepartment[0].department.name, 'HR');
    assert.equal(hr.topCategories[0].category.name, 'Payroll');
    const it = await summary('ITA');
    assert.equal(it.totals.opened, 3);
    assert.equal((await summary('ITA', { department: ids.maint })).totals.opened, 0);
    const options = await ok(api.call('GET', '/reports/options', { token: tokens.ITA }));
    assert.deepEqual(
      options.departments.map((d) => d.name),
      ['IT'],
    );
  },
);

test('exports are audited, limited to the scope, and carry no issue text', { skip }, async () => {
  const csv = await api.call('GET', '/reports/export?format=csv', { token: tokens.ADMIN1 });
  assert.equal(csv.status, 200);
  const lines = csv.data
    .replace(/^\uFEFF/, '')
    .trim()
    .split('\r\n');
  assert.equal(lines.length, 1 + 4);
  assert.match(lines[0], /^Ticket,Opened,Department,Category/);
  assert.ok(!/printer|salary|Payroll/i.test(csv.data), 'no issue text, no restricted ticket');
  assert.ok(csv.data.includes(`"'=HYPERLINK(""http://x"")"`), 'formula cells are neutralised');
  const audit = await AuditEvent.findOne({ action: 'REPORT_EXPORTED' }).lean();
  assert.equal(audit.changes.rows.to, 4);
  assert.equal(audit.changes.format.to, 'csv');

  const xlsx = await api.call('GET', '/reports/export?format=xlsx', {
    token: tokens.HRA,
    raw: true,
  });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-disposition'), /tickets-.*\.xlsx/);
  const sheet = await parseSpreadsheet(Buffer.from(await xlsx.data.arrayBuffer()), 'report.xlsx');
  assert.equal(sheet.rows.length, 1);
  assert.equal(sheet.rows[0][3], 'Payroll', 'HR staff export their own restricted ticket');
  assert.equal(
    (await api.call('GET', '/reports/export?format=pdf', { token: tokens.ADMIN1 })).status,
    400,
  );
});

test(
  'the audit report lists and exports changes, with contact details masked',
  {
    skip,
  },
  async () => {
    assert.equal((await api.call('GET', '/audit-report', { token: tokens.ITA })).status, 403);
    const emp = await Employee.findOne({ employeeId: 'EMP1' });
    await ok(
      api.call('PATCH', `/employees/${emp.id}`, {
        token: tokens.ADMIN1,
        body: { phone: '9876543210' },
      }),
    );
    const report = await ok(
      api.call('GET', '/audit-report?action=REPORT_EXPORTED', { token: tokens.ADMIN1 }),
    );
    assert.equal(report.total, 2);
    assert.ok(report.actions.includes('EMPLOYEE_UPDATED'));
    const csv = await ok(
      api.call('GET', '/audit-report/export?entity=Employee', { token: tokens.ADMIN1 }),
    );
    assert.match(csv, /EMPLOYEE_UPDATED/);
    assert.ok(!csv.includes('9876543210'), 'the number is masked');
    assert.ok(await AuditEvent.findOne({ action: 'AUDIT_EXPORTED' }));
  },
);

test('master-data health shows orphaned categories', { skip }, async () => {
  const lab = await Department.create({ code: 'LAB', name: 'Lab', receivesTickets: true });
  await Category.create({ code: 'LAB-EQ', name: 'Lab equipment', department: lab });
  await Department.updateOne({ _id: lab._id }, { $set: { active: false } });
  const health = await ok(api.call('GET', '/masters/exceptions', { token: tokens.ADMIN1 }));
  assert.deepEqual(
    health.categoriesOrphaned.map((c) => c.code),
    ['LAB-EQ'],
  );
});

test(
  'every settings change is kept as a version with its editor; retention applies',
  {
    skip,
  },
  async () => {
    const put = (body) => api.call('PUT', '/settings/retention', { token: tokens.ADMIN1, body });
    assert.equal(
      (await put({ settings: { transcriptionLogDays: 365, notificationDays: 90 } })).status,
      400,
    );
    assert.equal(
      (await put({ settings: { transcriptionLogDays: 1, notificationDays: 90 }, reason: 'x y' }))
        .status,
      400,
    );
    await ok(
      put({
        settings: { transcriptionLogDays: 365, notificationDays: 30 },
        reason: 'Agreed with IT security',
      }),
    );
    const { policy } = await ok(api.call('GET', '/sla/policy', { token: tokens.ADMIN1 }));
    await ok(
      api.call('PUT', '/sla/policy', {
        token: tokens.ADMIN1,
        body: { policy: { ...policy, warnAtPercent: 75 }, reason: 'Earlier warning' },
      }),
    );
    const overview = await ok(api.call('GET', '/settings/history', { token: tokens.ADMIN1 }));
    const versions = Object.fromEntries(overview.map((s) => [s.setting, s.version]));
    assert.equal(versions['retention.settings'], 1);
    assert.equal(versions['sla.policy'], 1);
    const [sla] = await ok(
      api.call('GET', '/settings/history?setting=sla.policy', { token: tokens.ADMIN1 }),
    );
    assert.deepEqual(
      [sla.editor.name, sla.reason, sla.value.warnAtPercent],
      ['Admin', 'Earlier warning', 75],
    );
    assert.equal((await api.call('GET', '/settings/history', { token: tokens.ITA })).status, 403);

    await Notification.collection.insertOne({
      dedupeKey: 'old',
      kind: 'REPLY',
      channel: 'IN_APP',
      status: 'DELIVERED',
      createdAt: new Date(Date.now() - 31 * DAY),
    });
    const deleted = await applyRetention();
    assert.equal(deleted.notifications, 1);
    assert.ok(!(await Notification.findOne({ dedupeKey: 'old' })));
  },
);

test(
  'level-2 escalations go to the named contacts instead of every admin',
  {
    skip,
  },
  async () => {
    await ok(
      api.call('PUT', '/notifications/admin/settings', {
        token: tokens.ADMIN1,
        body: {
          settings: { whatsappEnabled: false, templates: {}, escalationContacts: [ids.itStaff] },
          reason: 'Facilities manager covers escalations',
        },
      }),
    );
    await runSlaSweep({ now: new Date() });
    const escalated = async (employeeId) => {
      const employee = await Employee.findOne({ employeeId });
      return Notification.findOne({
        recipient: employee._id,
        kind: 'ESCALATED',
        ticket: ids.overdue,
      });
    };
    for (let i = 0; i < 40 && !(await escalated('ITA')); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(await escalated('ITA'), 'the named contact is alerted');
    assert.ok(await escalated('MTA'), "the department's staff are alerted");
    assert.equal(await escalated('ADMIN1'), null, 'admins are not, when contacts are named');
  },
);
