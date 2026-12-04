// Phase 2 acceptance scenarios through the HTTP API against a real MongoDB.
// Skipped unless TEST_MONGO_URI is set (see README). Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { AuditEvent, Employee, HodAssignment, ImportRun, Ticket } from '../src/models.js';
import { csvForm, skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
let api;
let admin;
const ids = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingMode: 'AUTO' });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  admin = await api.login('ADMIN1');
});
after(async () => {
  if (!skip) await api.close();
});

const MAPPING = {
  employeeId: 'Emp Code',
  name: 'Employee Name',
  department: 'Dept',
  phone: 'Mobile',
  status: 'Status',
};

async function importCsv(csv, options = {}) {
  const upload = await api.call('POST', '/imports/employees', { token: admin, form: csvForm(csv) });
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  const preview = await api.call('POST', `/imports/${upload.data.id}/preview`, {
    token: admin,
    body: { mapping: MAPPING, options },
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  return { upload: upload.data, preview: preview.data, id: upload.data.id };
}

const commit = (id) => api.call('POST', `/imports/${id}/commit`, { token: admin });
const employee = (employeeId) => Employee.findOne({ employeeId }).lean();

const FIRST_FILE = [
  'Emp Code,Employee Name,Dept,Mobile,Status',
  '2001,Priya S,Information Technology,98765 43210,Active',
  '2002,Ravi K,Information Technology,,Active',
  '2003,Meena T,Nursing,12345,Active',
  '2004,Old Leaver,Nursing,,Resigned',
  ',No Id,Nursing,,Active',
  '2006,Dup One,Nursing,,Active',
  '2006,Dup Two,Nursing,,Active',
  '2007,"=HYPERLINK(""x"")",Nursing,,on leave',
].join('\n');

test('non-admins cannot reach master data or imports', { skip }, async () => {
  await api.createAccount({ employeeId: 'STAFF1', name: 'Staff' });
  const staff = await api.login('STAFF1');
  for (const path of [
    '/employees',
    '/departments',
    '/categories',
    '/imports',
    '/masters/exceptions',
  ]) {
    assert.equal((await api.call('GET', path, { token: staff })).status, 403, path);
  }
});

test(
  'upload suggests a mapping; preview lists problems before anything is written',
  { skip },
  async () => {
    const { upload, preview, id } = await importCsv(FIRST_FILE);
    ids.firstRun = id;
    assert.deepEqual(upload.suggestedMapping, MAPPING);
    assert.equal(await Employee.countDocuments({ employeeId: /^20/ }), 0, 'preview writes nothing');

    const { summary } = preview;
    assert.equal(summary.rows, 8);
    assert.equal(summary.errors, 4, 'blank ID, two duplicate rows, unknown status');
    assert.equal(summary.create, 3);
    assert.equal(summary.skippedInactive, 1, 'a leaver unknown to us is not created');
    assert.equal(summary.newDepartments, 2);
    assert.deepEqual(summary.phones, { present: 1, missing: 2, invalid: 1 });
    assert.ok(
      preview.errors.some((e) => e.problems.includes('Employee ID 2006 appears on rows 7, 8')),
    );
  },
);

test(
  'the issues download lists every problem row with formulas neutralised',
  { skip },
  async () => {
    const csv = await api.call('GET', `/imports/${ids.firstRun}/issues.csv`, { token: admin });
    assert.equal(csv.status, 200);
    assert.ok(csv.data.includes(`"'=HYPERLINK(""x"")"`), csv.data);
    assert.ok(csv.data.includes('Status ""on leave"" is not recognised'));
    assert.ok(csv.data.includes('is not a valid Indian mobile'));
  },
);

test(
  'commit creates employees without login access and new home departments',
  { skip },
  async () => {
    const result = await commit(ids.firstRun);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.inserted, 3);
    assert.equal(result.data.departmentsCreated, 2);

    const priya = await employee('2001');
    assert.equal(priya.phone, '+919876543210');
    assert.equal(priya.phoneVerified, false);
    assert.equal(priya.role, 'EMPLOYEE');
    assert.equal(priya.source.system, 'HR_IMPORT');
    assert.equal(priya.passwordHash, undefined);
    assert.equal(await api.login('2001', ''), null, 'no password, no sign-in');

    const departments = (await api.call('GET', '/departments', { token: admin })).data;
    const it = departments.find((d) => d.name === 'Information Technology');
    assert.equal(it.code, 'INFORMATION-TECHNOLOGY');
    assert.equal(it.receivesTickets, false);
    ids.it = it._id;

    assert.equal((await commit(ids.firstRun)).status, 409, 'a run commits once');
  },
);

test('re-importing the same file creates no duplicates', { skip }, async () => {
  const { upload, preview, id } = await importCsv(FIRST_FILE);
  assert.ok(upload.alreadyImported, 'warns the file was imported before');
  assert.equal(preview.summary.create, 0);
  assert.equal(preview.summary.update, 0);
  assert.equal(preview.summary.unchanged, 3);
  assert.equal((await commit(id)).status, 200);
  assert.equal(await Employee.countDocuments({ employeeId: { $in: ['2001', '2002', '2003'] } }), 3);
});

test('a name change updates the same account', { skip }, async () => {
  const before = await employee('2002');
  const { preview, id } = await importCsv(
    'Emp Code,Employee Name,Dept,Mobile,Status\n2002,Ravi Kumar,Information Technology,,Active\n',
  );
  assert.equal(preview.summary.update, 1);
  assert.deepEqual(preview.samples.updates[0].changes.name, { from: 'Ravi K', to: 'Ravi Kumar' });
  assert.equal(preview.summary.missingFromFile, 2, 'reported, but not deactivated by default');
  assert.equal(preview.summary.deactivate, 0);
  await commit(id);
  const afterUpdate = await employee('2002');
  assert.equal(String(afterUpdate._id), String(before._id));
  assert.equal(afterUpdate.name, 'Ravi Kumar');
  assert.equal(afterUpdate.phone, undefined, 'blank cells do not erase data');
  assert.equal((await employee('2001')).active, true);
});

test(
  'a transfer to another home department keeps the account, role and session, and is audited',
  { skip },
  async () => {
    const adminHash = (await Employee.findOne({ employeeId: 'ADMIN1' }).select('+passwordHash'))
      .passwordHash;
    await Employee.updateOne({ employeeId: '2003' }, { $set: { passwordHash: adminHash } });
    const meenaToken = await api.login('2003');
    const before = await employee('2003');

    const { preview, id } = await importCsv(
      'Emp Code,Employee Name,Dept,Mobile,Status\n2003,Meena T,Information Technology,,Active\n',
    );
    assert.equal(preview.summary.update, 1);
    assert.equal(preview.summary.create, 0);
    assert.deepEqual(Object.keys(preview.samples.updates[0].changes), ['department']);
    await commit(id);

    const moved = await employee('2003');
    assert.equal(String(moved._id), String(before._id), 'same account');
    assert.equal(String(moved.department), ids.it);
    assert.equal(moved.role, before.role);
    assert.equal(moved.sessionVersion, before.sessionVersion);
    assert.equal(
      (await api.call('GET', '/me', { token: meenaToken })).status,
      200,
      'a transfer does not end the session',
    );
    const audit = await AuditEvent.findOne({
      action: 'EMPLOYEE_UPDATED',
      entityId: moved._id,
      importRun: id,
    }).lean();
    assert.ok(audit?.changes?.department, 'the department change is in the audit trail');
  },
);

test('a service department gets a HoD and backup; tickets route to the HoD', { skip }, async () => {
  const priya = await employee('2001');
  const ravi = await employee('2002');
  ids.priya = String(priya._id);
  ids.ravi = String(ravi._id);

  const noReceive = await api.call('PUT', `/departments/${ids.it}/hod`, {
    token: admin,
    body: { role: 'PRIMARY', employee: ids.priya, reason: 'Pilot owner' },
  });
  assert.equal(noReceive.status, 400, 'home departments cannot have HoDs');

  await api.call('PATCH', `/departments/${ids.it}`, {
    token: admin,
    body: { receivesTickets: true },
  });
  for (const [role, person] of [
    ['PRIMARY', ids.priya],
    ['BACKUP', ids.ravi],
  ]) {
    const result = await api.call('PUT', `/departments/${ids.it}/hod`, {
      token: admin,
      body: { role, employee: person, reason: 'Pilot owner' },
    });
    assert.equal(result.status, 200, JSON.stringify(result.data));
  }
  assert.equal((await employee('2001')).role, 'HOD');

  const category = await api.call('POST', '/categories', {
    token: admin,
    body: {
      code: 'it-printer',
      name: 'Printers',
      department: ids.it,
      keywords: ['printer', ' Printer ', 'printing'],
    },
  });
  assert.equal(category.status, 201);
  assert.deepEqual(category.data.keywords, ['printer', 'printing'], 'keywords are de-duplicated');

  const ticket = await api.call('POST', '/tickets', {
    token: admin,
    body: { description: 'Emergency lab printer is not working' },
  });
  assert.equal(ticket.data.status, 'ASSIGNED');
  assert.equal(ticket.data.hod._id, ids.priya);
  ids.ticket = ticket.data._id;
});

test('changing the HoD while a ticket is open moves it and keeps history', { skip }, async () => {
  await api.call('PUT', `/departments/${ids.it}/hod`, {
    token: admin,
    body: { role: 'BACKUP', employee: null, reason: 'Ravi becomes primary' },
  });
  const change = await api.call('PUT', `/departments/${ids.it}/hod`, {
    token: admin,
    body: { role: 'PRIMARY', employee: ids.ravi, reason: 'Priya moves to projects' },
  });
  assert.equal(change.data.ticketsMoved, 1);
  await api.call('PUT', `/departments/${ids.it}/hod`, {
    token: admin,
    body: { role: 'BACKUP', employee: ids.priya, reason: 'Priya covers as backup' },
  });

  const ticket = await Ticket.findById(ids.ticket).lean();
  assert.equal(String(ticket.hod), ids.ravi);
  const moved = ticket.events.find((e) => e.action === 'REASSIGNED');
  assert.deepEqual([moved.from, moved.to], [ids.priya, ids.ravi]);

  const history = (await api.call('GET', `/departments/${ids.it}/history`, { token: admin })).data;
  const primaries = history.assignments.filter((a) => a.role === 'PRIMARY');
  assert.equal(primaries.length, 2);
  assert.ok(
    primaries.find((a) => a.employee.employeeId === '2001').effectiveTo,
    'old term has an end date',
  );
  assert.equal(primaries.find((a) => a.employee.employeeId === '2002').effectiveTo, undefined);
});

test(
  'a HoD who resigns loses access at once and their tickets go to the backup',
  { skip },
  async () => {
    await Employee.updateOne(
      { employeeId: '2002' },
      {
        $set: {
          passwordHash: (await Employee.findOne({ employeeId: 'ADMIN1' }).select('+passwordHash'))
            .passwordHash,
        },
      },
    );
    const raviToken = await api.login('2002');
    assert.ok(raviToken);

    const { preview, id } = await importCsv(
      'Emp Code,Employee Name,Dept,Mobile,Status\n2002,Ravi Kumar,Information Technology,,Resigned\n',
    );
    assert.equal(preview.summary.deactivate, 1);
    assert.deepEqual(preview.samples.hodLeavers[0].posts, ['HoD of Information Technology']);
    assert.equal(preview.summary.openTicketsToMove, 1);
    const result = await commit(id);
    assert.equal(result.data.deactivated, 1);
    assert.equal(result.data.ticketsMoved, 1);

    assert.equal(
      (await api.call('GET', '/me', { token: raviToken })).status,
      401,
      'existing session ends',
    );
    assert.equal(await api.login('2002'), null, 'cannot sign in again');
    const ticket = await Ticket.findById(ids.ticket).lean();
    assert.equal(String(ticket.hod), ids.priya, 'backup now holds it');
    assert.equal(await HodAssignment.countDocuments({ employee: ids.ravi, effectiveTo: null }), 0);

    const tickets = (await api.call('GET', '/tickets', { token: admin })).data;
    assert.ok(
      tickets.some((t) => t._id === ids.ticket),
      'history stays readable to authorised users',
    );
  },
);

test(
  'when nobody is left the ticket returns to triage and exceptions say why',
  { skip },
  async () => {
    const { preview, id } = await importCsv(
      'Emp Code,Employee Name,Dept,Mobile,Status\n2003,Meena T,Nursing,,Active\n',
      { deactivateMissing: true },
    );
    assert.deepEqual(
      preview.samples.deactivations.map((d) => d.employeeId).sort(),
      ['2001'],
      'only HR-imported, active employees missing from the file; admin accounts are never touched',
    );
    await commit(id);

    const ticket = await Ticket.findById(ids.ticket).lean();
    assert.equal(ticket.status, 'TRIAGE');
    assert.equal(ticket.hod, undefined);

    const exceptions = (await api.call('GET', '/masters/exceptions', { token: admin })).data;
    assert.deepEqual(
      exceptions.departmentsWithoutOwner.map((d) => d.name),
      ['Information Technology'],
    );
    assert.deepEqual(
      exceptions.categoriesWithoutOwner.map((c) => c.code),
      ['IT-PRINTER'],
    );
    assert.equal(exceptions.triageQueue, 1);
    assert.equal((await employee('ADMIN1')).active, true);
  },
);

test('commit refuses when data changed after the preview', { skip }, async () => {
  const { id } = await importCsv(
    'Emp Code,Employee Name,Dept,Mobile,Status\n2003,Meena Thangaraj,Nursing,,Active\n',
  );
  await Employee.updateOne({ employeeId: '2003' }, { $set: { name: 'Changed Meanwhile' } });
  const result = await commit(id);
  assert.equal(result.status, 409);
  assert.equal((await ImportRun.findById(id).lean()).status, 'PREVIEWED');
  assert.equal((await commit(id)).status, 200, 'the refreshed preview can be committed');
  assert.equal((await employee('2003')).name, 'Meena Thangaraj');
});

test(
  'admins can search, edit contacts and deactivate employees, with audit history',
  { skip },
  async () => {
    const search = await api.call('GET', '/employees?q=meena', { token: admin });
    assert.equal(search.data.total, 1);
    const meenaId = search.data.items[0]._id;

    assert.equal(
      (await api.call('PATCH', `/employees/${meenaId}`, { token: admin, body: { phone: '123' } }))
        .status,
      400,
    );
    await api.call('PATCH', `/employees/${meenaId}`, {
      token: admin,
      body: { phone: '9123456789' },
    });
    const meena = await employee('2003');
    assert.deepEqual([meena.phone, meena.phoneSource], ['+919123456789', 'ADMIN']);

    // An HR file with a different number does not override the admin's correction.
    const { preview } = await importCsv(
      'Emp Code,Employee Name,Dept,Mobile,Status\n2003,Meena Thangaraj,Nursing,9000000000,Active\n',
    );
    assert.equal(preview.summary.update, 0);
    assert.match(preview.warnings[0].warnings[0], /admin entered/);

    assert.equal(
      (await api.call('PATCH', `/employees/${meenaId}`, { token: admin, body: { active: false } }))
        .status,
      400,
      'a reason is required',
    );
    await api.call('PATCH', `/employees/${meenaId}`, {
      token: admin,
      body: { active: false, reason: 'Left' },
    });
    const detail = (await api.call('GET', `/employees/${meenaId}`, { token: admin })).data;
    assert.equal(detail.active, false);
    assert.deepEqual(
      detail.history.map((h) => h.action),
      // Newest first: phone (admin), name, back to Nursing, the transfer to IT, then the import.
      [
        'EMPLOYEE_DEACTIVATED',
        'EMPLOYEE_UPDATED',
        'EMPLOYEE_UPDATED',
        'EMPLOYEE_UPDATED',
        'EMPLOYEE_UPDATED',
        'EMPLOYEE_IMPORTED',
      ],
    );
  },
);
