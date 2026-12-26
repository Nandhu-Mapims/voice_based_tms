// Phase 3 acceptance scenarios through the HTTP API against a real MongoDB: first sign-in with the
// default password, admin reset, lockout, password change, and ticket intake (duplicate taps,
// visibility, attachments).
// Skipped unless TEST_MONGO_URI is set (see README). Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { AuditEvent, Category, Department, Employee, Ticket } from '../src/models.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
const NEW_PASSWORD = 'my new pass phrase 42';
const DEFAULT_PASSWORD = 'Welcome-Default-1';
let api;
let admin;
const ids = {};
const tokens = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({
    env: {
      LOGIN_LOCKOUT_THRESHOLD: '3',
      LOGIN_RATE_LIMIT_PER_ACCOUNT: '50',
      DEFAULT_PASSWORD,
    },
    routingMode: 'AUTO',
  });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  admin = await api.login('ADMIN1');

  const nursing = await Department.create({ name: 'Nursing', code: 'NUR' });
  const it = await Department.create({
    name: 'Information Technology',
    code: 'IT',
    receivesTickets: true,
    serviceHours: 'Mon–Sat 8:00–20:00',
  });
  // IT's staff: an employee whose home department is IT.
  await api.createAccount({ employeeId: 'ITSTAFF1', name: 'IT Staff', department: it._id });
  await Category.create({
    code: 'PRINTER',
    name: 'Printer',
    keywords: ['printer'],
    department: it,
  });
  ids.nursing = nursing.id;
  ids.it = it.id;
  tokens.staff = await api.login('ITSTAFF1');

  // As after an HR import: no password of their own, so they sign in with the default one.
  for (const [employeeId, name] of [
    ['3001', 'Anitha R'],
    ['3002', 'Kumar S'],
    ['3003', 'Lakshmi P'],
  ])
    await api.createAccount({ employeeId, name, password: null, department: nursing._id });
  ids.anitha = (await Employee.findOne({ employeeId: '3001' })).id;
  await api.createAccount({ employeeId: 'OTHER1', name: 'Other Staff' });
  tokens.other = await api.login('OTHER1');
});
after(async () => {
  if (!skip) await api.close();
});

const login = (employeeId, password) =>
  api.call('POST', '/auth/login', { body: { employeeId, password } });
const choosePassword = (token, newPassword = NEW_PASSWORD) =>
  api.call('POST', '/auth/change-password', { token, body: { newPassword } });

test(
  'an imported employee signs in with the default password and must choose their own',
  { skip },
  async () => {
    assert.equal((await login('3001', NEW_PASSWORD)).status, 401, 'no password of their own yet');

    const first = await login('3001', DEFAULT_PASSWORD);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.user.passwordChangeRequired, true);
    const limited = first.data.token;

    // That session may only see who it is and choose a password.
    assert.equal(
      (await api.call('GET', '/me', { token: limited })).data.passwordChangeRequired,
      true,
    );
    const refused = await api.call('GET', '/tickets?scope=mine', { token: limited });
    assert.equal(refused.status, 403);
    assert.equal(refused.data.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await api.call('POST', '/auth/mfa/setup', { token: limited })).status, 403);

    const weak = await choosePassword(limited, 'short');
    assert.equal(weak.status, 400);
    assert.match(weak.data.error, /6 to 200/);
    // The first screen shows HR's details and sends the corrected ones with the password.
    assert.equal((await api.call('GET', '/me/profile', { token: limited })).status, 200);
    const patched = await api.call('PATCH', '/me/profile', { token: limited, body: {} });
    assert.equal(patched.status, 403, 'nothing changes before they have a password');
    const first1 = (details) =>
      api.call('POST', '/auth/change-password', {
        token: limited,
        body: { newPassword: NEW_PASSWORD, details },
      });
    assert.equal((await first1({ phone: '12' })).status, 400);
    assert.equal((await api.call('GET', '/me', { token: limited })).status, 200, 'not changed yet');
    const same = await first1({ designation: 'Ward clerk' });
    assert.equal(same.data.user.designation, 'Ward clerk');
    assert.equal(same.status, 200, JSON.stringify(same.data));
    tokens.anitha = same.data.token;
    assert.equal(same.data.user.passwordChangeRequired, false);
    assert.deepEqual(
      { name: same.data.user.name, department: same.data.user.department },
      { name: 'Anitha R', department: 'Nursing' },
    );
    // The limited session ended; the default no longer works for this account.
    assert.equal((await api.call('GET', '/me', { token: limited })).status, 401);
    assert.equal((await login('3001', DEFAULT_PASSWORD)).status, 401);

    const me = await api.call('GET', '/me', { token: tokens.anitha });
    assert.equal(me.data.employeeId, '3001');
    assert.equal(me.data.department, 'Nursing');

    const detail = await api.call('GET', `/employees/${ids.anitha}`, { token: admin });
    assert.equal(detail.data.activated, true);
    assert.ok(detail.data.activatedAt);
    assert.ok(detail.data.history.some((h) => h.action === 'DEFAULT_PASSWORD_REPLACED'));
  },
);

test(
  'an employee keeps their own number, email and designation up to date, but not name or department',
  { skip },
  async () => {
    const token = tokens.anitha;
    const patch = (body) => api.call('PATCH', '/me/profile', { token, body });
    assert.equal((await api.call('GET', '/me', { token })).data.contactNeeded, true);
    for (const body of [{ phone: '123' }, { phone: '' }, { email: 'x' }, { designation: 5 }])
      assert.equal((await patch(body)).status, 400, JSON.stringify(body));

    // Confirming needs a number on record.
    assert.equal((await patch({ confirmPhone: true })).data.phoneVerified, false);
    await Employee.updateOne({ _id: ids.anitha }, { $set: { phone: '+919000000001' } });
    assert.equal((await patch({ confirmPhone: true })).data.phoneVerified, true);

    const before = await Employee.findById(ids.anitha).lean();
    const saved = await patch({
      phone: '98765 43210',
      email: 'Anitha@Example.org',
      designation: ' Staff nurse ',
      name: 'Someone Else',
      department: null,
      role: 'ADMIN',
    });
    assert.deepEqual(saved.data, {
      phone: '+91 ••••• •3210',
      phoneVerified: true,
      email: 'anitha@example.org',
      designation: 'Staff nurse',
    });
    const after = await Employee.findById(ids.anitha).lean();
    assert.deepEqual(
      [after.phone, after.phoneSource, after.phoneVerifiedBy],
      ['+919876543210', 'SELF', 'SELF'],
    );
    assert.deepEqual(
      [after.name, String(after.department), after.role],
      [before.name, String(before.department), before.role],
    );
    assert.equal((await api.call('GET', '/me', { token })).data.contactNeeded, false);
    assert.ok(await AuditEvent.findOne({ entityId: ids.anitha, action: 'PROFILE_UPDATED' }));
  },
);

test(
  'an admin resets a forgotten password to the default; old sessions end',
  { skip },
  async () => {
    const path = `/employees/${ids.anitha}/reset-password`;
    assert.equal(
      (await api.call('POST', path, { token: tokens.anitha, body: { reason: 'x' } })).status,
      403,
    );
    assert.equal((await api.call('POST', path, { token: admin, body: {} })).status, 400, 'reason');
    const reset = await api.call('POST', path, { token: admin, body: { reason: 'Forgot it' } });
    assert.equal(reset.status, 200, JSON.stringify(reset.data));
    assert.equal((await api.call('GET', '/me', { token: tokens.anitha })).status, 401);

    const again = await login('3001', DEFAULT_PASSWORD);
    assert.equal(again.data.user.passwordChangeRequired, true);
    const chosen = await choosePassword(again.data.token, 'a fresh passphrase 2');
    assert.equal(chosen.status, 200, JSON.stringify(chosen.data));
    tokens.anitha = chosen.data.token;
    assert.equal((await api.call('GET', '/me', { token: tokens.anitha })).status, 200);
    const actions = (await AuditEvent.find({ entityId: ids.anitha })).map((e) => e.action);
    assert.ok(actions.includes('PASSWORD_RESET_TO_DEFAULT'));

    // Not their own account, not without a default password configured (covered by unit tests).
    const self = await api.call(
      'POST',
      `/employees/${(await Employee.findOne({ employeeId: 'ADMIN1' })).id}/reset-password`,
      {
        token: admin,
        body: { reason: 'Self' },
      },
    );
    assert.equal(self.status, 400);
  },
);

test('repeated wrong passwords lock the account until an admin unlocks it', { skip }, async () => {
  assert.equal((await login('3001', 'wrong password 1')).status, 401);
  assert.equal((await login('3001', 'wrong password 2')).status, 401);
  const locked = await login('3001', 'wrong password 3');
  assert.equal(locked.status, 423);
  assert.match(locked.data.error, /locked until/);
  assert.equal((await login('3001', 'a fresh passphrase 2')).status, 423, 'even the right one');

  const listed = await api.call('GET', '/employees?account=locked', { token: admin });
  assert.deepEqual(
    listed.data.items.map((e) => e.employeeId),
    ['3001'],
  );
  const noReason = await api.call('POST', `/employees/${ids.anitha}/unlock`, {
    token: admin,
    body: {},
  });
  assert.equal(noReason.status, 400);
  const unlocked = await api.call('POST', `/employees/${ids.anitha}/unlock`, {
    token: admin,
    body: { reason: 'Verified by phone' },
  });
  assert.equal(unlocked.status, 200);
  assert.equal((await login('3001', 'a fresh passphrase 2')).status, 200);
  const actions = (await AuditEvent.find({ entityId: ids.anitha })).map((e) => e.action);
  assert.ok(actions.includes('ACCOUNT_LOCKED') && actions.includes('ACCOUNT_UNLOCKED'));
});

test('changing the password ends other sessions and keeps this one', { skip }, async () => {
  const other = (await login('3001', 'a fresh passphrase 2')).data.token;
  const change = (currentPassword, newPassword) =>
    api.call('POST', '/auth/change-password', {
      token: tokens.anitha,
      body: { currentPassword, newPassword },
    });
  assert.equal((await change('not my password', NEW_PASSWORD)).status, 400);
  assert.match((await change('a fresh passphrase 2', 'contains 3001 id x')).data.error, /ID/);
  const changed = await change('a fresh passphrase 2', NEW_PASSWORD);
  assert.equal(changed.status, 200);
  assert.equal((await api.call('GET', '/me', { token: other })).status, 401);
  tokens.anitha = changed.data.token;
  assert.equal((await api.call('GET', '/me', { token: tokens.anitha })).status, 200);
});

test(
  'the default password cannot be kept, and a deactivated employee cannot use it',
  { skip },
  async () => {
    const kumar = await login('3002', DEFAULT_PASSWORD);
    assert.equal(kumar.status, 200);
    const kept = await choosePassword(kumar.data.token, DEFAULT_PASSWORD);
    assert.equal(kept.status, 400);
    assert.match(kept.data.error, /not the default/);

    const lakshmi = await Employee.findOne({ employeeId: '3003' });
    await api.call('PATCH', `/employees/${lakshmi.id}`, {
      token: admin,
      body: { active: false, reason: 'Left' },
    });
    assert.equal((await login('3003', DEFAULT_PASSWORD)).status, 401);
  },
);

test(
  'an admin adds an employee, who then signs in with the default password',
  { skip },
  async () => {
    const add = (token, body) => api.call('POST', '/employees', { token, body });
    const body = {
      employeeId: 'NEW-4001',
      name: 'Priya V',
      department: ids.nursing,
      designation: 'Staff Nurse',
      phone: '98765 43210',
      role: 'EMPLOYEE',
    };
    assert.equal((await add(tokens.other, body)).status, 403, 'admins only');
    assert.equal((await add(admin, { ...body, name: '' })).status, 400);
    assert.equal((await add(admin, { ...body, employeeId: '  ' })).status, 400);
    assert.equal((await add(admin, { ...body, phone: '12345' })).status, 400);

    const created = await add(admin, body);
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const duplicate = await add(admin, body);
    assert.equal(duplicate.status, 409);
    assert.match(duplicate.data.error, /already exists/);

    const stored = await Employee.findById(created.data.id).select('+passwordHash').lean();
    assert.equal(stored.passwordHash, undefined, 'no password of their own');
    assert.equal(stored.phone, '+919876543210');
    assert.equal(stored.source.system, 'ADMIN');
    const first = await login('NEW-4001', DEFAULT_PASSWORD);
    assert.equal(first.status, 200);
    assert.equal(first.data.user.passwordChangeRequired, true);
    assert.equal(first.data.user.department, 'Nursing');
    const audit = await AuditEvent.findOne({ entityId: stored._id, action: 'EMPLOYEE_CREATED' });
    assert.ok(audit, 'audited');
  },
);

test('duplicate taps on submit create one ticket', { skip }, async () => {
  const body = {
    clientRequestId: 'draft-0001-abcdef',
    description: 'The printer in ward 3 shows a paper jam and will not print',
    location: 'Ward 3 nurses station',
    startedWhen: 'TODAY',
    serviceStopped: 'YES',
    languageCode: 'en-IN',
    source: 'VOICE',
  };
  const results = await Promise.all(
    [1, 2, 3].map(() => api.call('POST', '/tickets', { token: tokens.anitha, body })),
  );
  const numbers = new Set(results.map((r) => r.data.number));
  assert.equal(numbers.size, 1, 'every reply names the same ticket');
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(await Ticket.countDocuments({ clientRequestId: body.clientRequestId }), 1);

  const receipt = results.find((r) => r.status === 201).data;
  assert.equal(receipt.status, 'ASSIGNED');
  assert.equal(receipt.department.name, 'Information Technology');
  assert.equal(receipt.department.serviceHours, 'Mon–Sat 8:00–20:00');
  assert.deepEqual(
    [receipt.startedWhen, receipt.serviceStopped, receipt.source, receipt.requester.department],
    ['TODAY', 'YES', 'VOICE', 'Nursing'],
  );
  ids.ticket = receipt._id;

  // A new draft (new id) is a new ticket; a bad choice is refused.
  const second = await api.call('POST', '/tickets', {
    token: tokens.anitha,
    body: { ...body, clientRequestId: 'draft-0002-abcdef', description: 'Need help with my login' },
  });
  assert.equal(second.status, 201);
  assert.equal(second.data.status, 'TRIAGE');
  const bad = await api.call('POST', '/tickets', {
    token: tokens.anitha,
    body: { ...body, clientRequestId: 'draft-0003-abcdef', startedWhen: 'LAST_YEAR' },
  });
  assert.equal(bad.status, 400);
});

test(
  'ticket numbers are short and count up, also for submits at the same moment',
  { skip },
  async () => {
    // Its own requester and text that matches no department, so the later tests' lists stay as
    // they were.
    await api.createAccount({ employeeId: 'NUMBERS1', name: 'Numbers Test' });
    const token = await api.login('NUMBERS1');
    const before = await Ticket.countDocuments();
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        api.call('POST', '/tickets', {
          token,
          body: {
            clientRequestId: `numbers-000${n}-abcdef`,
            description: `Question number ${n} about my leave days`,
          },
        }),
      ),
    );
    assert.deepEqual(new Set(results.map((r) => r.status)), new Set([201]));
    const numbers = results.map((r) => r.data.number);
    for (const number of numbers) assert.match(number, /^TKT-\d{4,}$/);
    const counted = numbers.map((n) => Number(n.slice(4))).sort((a, b) => a - b);
    assert.equal(new Set(counted).size, 5, 'no two tickets share a number');
    assert.equal(counted[4] - counted[0], 4, 'one after another');
    // The first ticket of a new system is TKT-1001 (duplicate taps may skip a number or two).
    const first = await Ticket.findOne().sort({ createdAt: 1 });
    assert.ok(before > 0 && /^TKT-100[1-3]$/.test(first.number), first.number);
  },
);

test('malformed intake and action input is refused, never a server error', { skip }, async () => {
  const valid = { description: 'The monitor in ward 2 flickers all the time' };
  const intake = [
    { description: ['The monitor in ward 2 flickers'] },
    { description: { $gt: '' } },
    { description: 12345678901 },
    { description: 'short' },
    { description: 'x'.repeat(5001) },
    { ...valid, clientRequestId: { $ne: null } },
    { ...valid, clientRequestId: 'has spaces in it' },
    { ...valid, clientRequestId: 'x'.repeat(65) },
    { ...valid, location: ['Ward 2'] },
    { ...valid, location: 'x'.repeat(201) },
    { ...valid, startedWhen: { $in: ['TODAY'] } },
    { ...valid, serviceStopped: true },
    { ...valid, source: 'EMAIL' },
    { ...valid, voice: { transcriptionIds: 'not-a-list' } },
    { ...valid, voice: { transcriptionIds: [{ $ne: null }] } },
    { ...valid, voice: { transcriptionIds: Array(50).fill('6566d2f1c8f1a2b3c4d5e6f7') } },
    { ...valid, voice: { transcriptionIds: [], editedPercent: 150 } },
    { ...valid, voice: { transcriptionIds: [], editedPercent: '10' } },
    [valid],
  ];
  const before = await Ticket.countDocuments();
  for (const body of intake) {
    const reply = await api.call('POST', '/tickets', { token: tokens.anitha, body });
    assert.equal(reply.status, 400, `${JSON.stringify(body).slice(0, 80)} → ${reply.status}`);
    assert.ok(reply.data.requestId, 'errors carry the request id');
  }
  const notJson = await api.call('POST', '/tickets', {
    token: tokens.anitha,
    jsonText: '{"description": "unterminated',
  });
  assert.equal(notJson.status, 400);
  assert.equal(await Ticket.countDocuments(), before, 'nothing was created');

  const actions = [
    { action: { $ne: 'CANCEL' } },
    { action: 'DROP_TABLE' },
    { action: 'CANCEL', note: { text: 'x' } },
    { action: 'ADD_INFO', note: ['x'] },
    { action: 'PRIORITY', priority: 'WHENEVER' },
  ];
  for (const body of actions) {
    const reply = await api.call('POST', `/tickets/${ids.ticket}/actions`, {
      token: tokens.anitha,
      body,
    });
    assert.ok(
      reply.status >= 400 && reply.status < 500,
      `${JSON.stringify(body)} → ${reply.status}`,
    );
  }
  for (const id of ['not-an-id', '{"$ne":null}', '000000000000000000000000']) {
    const reply = await api.call('GET', `/tickets/${encodeURIComponent(id)}`, {
      token: tokens.anitha,
    });
    assert.ok([400, 404].includes(reply.status), `${id} → ${reply.status}`);
  }
  assert.equal((await Ticket.findById(ids.ticket).lean()).status, 'ASSIGNED', 'unchanged');
});

test(
  'the department hint follows the routing rules without creating anything',
  { skip },
  async () => {
    const before = await Ticket.countDocuments();
    const hint = await api.call('POST', '/tickets/suggest', {
      token: tokens.anitha,
      body: { text: 'printer not working in ward 3' },
    });
    assert.deepEqual(hint.data, {
      department: { _id: ids.it, name: 'Information Technology' },
      category: { name: 'Printer' },
      source: 'RULES',
      more: [],
      location: ['ward 3'],
      emergency: null,
      priority: { level: 'NORMAL', reasons: [], locked: false },
      privacy: [],
    });
    const none = await api.call('POST', '/tickets/suggest', {
      token: tokens.anitha,
      body: { text: 'something odd for UHID 12345678' },
    });
    assert.deepEqual(none.data, {
      department: null,
      more: [],
      location: [],
      emergency: null,
      priority: { level: 'NORMAL', reasons: [], locked: false },
      privacy: ['RECORD_NUMBER'],
    });
    assert.equal(await Ticket.countDocuments(), before);
  },
);

test('ticket lists and details are limited to the people involved', { skip }, async () => {
  const mine = await api.call('GET', '/tickets?scope=mine', { token: tokens.anitha });
  assert.equal(mine.data.length, 2);
  // Anyone may hold delegated work, so the queue answers everyone, with only their own work.
  const empty = await api.call('GET', '/tickets?scope=queue', { token: tokens.anitha });
  assert.deepEqual(empty.data, []);
  const queue = await api.call('GET', '/tickets?scope=queue&view=open', { token: tokens.staff });
  assert.deepEqual(
    queue.data.map((t) => t._id),
    [ids.ticket],
  );

  const path = `/tickets/${ids.ticket}`;
  assert.equal((await api.call('GET', path, { token: tokens.anitha })).status, 200);
  assert.equal((await api.call('GET', path, { token: tokens.staff })).status, 200);
  assert.equal((await api.call('GET', path, { token: admin })).status, 200);
  assert.equal((await api.call('GET', path, { token: tokens.other })).status, 404);
  assert.equal((await api.call('GET', '/tickets/not-an-id', { token: tokens.other })).status, 404);

  const asStaff = (await api.call('GET', path, { token: tokens.staff })).data;
  assert.ok(asStaff.actions.includes('TAKE'), 'any of IT staff can pick it up');
  assert.ok(!asStaff.actions.includes('CONFIRM'));
  const asRequester = (await api.call('GET', path, { token: tokens.anitha })).data;
  assert.ok(!asRequester.actions.includes('TAKE'));
  // The employee chose (or kept) the priority on the form, so they see it; the clocks are not theirs.
  assert.equal(asRequester.priority, asStaff.priority);
  assert.equal(asRequester.sla, undefined, 'the time targets are for the department');
  const blocked = await api.call('POST', `${path}/actions`, {
    token: tokens.other,
    body: { action: 'START' },
  });
  assert.equal(blocked.status, 404);
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const fileForm = (bytes, name, type, internal) => {
  const form = new FormData();
  if (internal) form.append('internal', 'true');
  form.append('file', new Blob([bytes], { type }), name);
  return form;
};

test('the requester attaches photos that only the people involved can open', { skip }, async () => {
  const path = `/tickets/${ids.ticket}/attachments`;
  const upload = (token, bytes, name, type = 'image/png', internal = false) =>
    api.call('POST', path, { token, form: fileForm(bytes, name, type, internal) });

  const svg = await upload(tokens.anitha, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'x.png');
  assert.equal(svg.status, 400, 'a fake PNG is refused');
  // The department may add its own files, here one the requester does not see.
  const internal = await upload(tokens.staff, PNG, 'staff.png', 'image/png', true);
  assert.equal(internal.status, 201);
  assert.equal(internal.data.internal, true);
  assert.equal((await upload(tokens.other, PNG, 'other.png')).status, 404);

  const added = await upload(
    tokens.anitha,
    PNG,
    'C:\\fakepath\\jam.png',
    'application/octet-stream',
  );
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal(added.data.name, 'jam.png');
  assert.equal(added.data.contentType, 'image/png');

  const file = `${path}/${added.data.fileId}`;
  const download = await api.call('GET', file, { token: tokens.staff, raw: true });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'image/png');
  assert.match(download.headers.get('cache-control'), /no-store/);
  assert.deepEqual(Buffer.from(await download.data.arrayBuffer()), PNG);
  assert.equal((await api.call('GET', file, { token: tokens.other })).status, 404);

  assert.equal((await upload(tokens.anitha, PNG, 'two.png')).status, 201);
  assert.equal((await upload(tokens.anitha, PNG, 'three.png')).status, 201);
  assert.equal((await upload(tokens.anitha, PNG, 'four.png')).status, 409);
  const detail = (await api.call('GET', `/tickets/${ids.ticket}`, { token: tokens.anitha })).data;
  assert.equal(detail.attachments.length, 3, 'the internal file is hidden from the requester');
  assert.equal(detail.canAttach, false);
  const staffView = (await api.call('GET', `/tickets/${ids.ticket}`, { token: tokens.staff })).data;
  assert.equal(staffView.attachments.length, 4);
  const hidden = `${path}/${internal.data.fileId}`;
  assert.equal((await api.call('GET', hidden, { token: tokens.anitha })).status, 404);
  assert.equal(detail.events.filter((e) => e.action === 'ATTACHMENT_ADDED').length, 3);
});

test('the requester confirms closure once IT staff resolve the ticket', { skip }, async () => {
  const path = `/tickets/${ids.ticket}/actions`;
  const act = (token, action, text) => api.call('POST', path, { token, body: { action, text } });
  assert.equal((await act(tokens.anitha, 'TAKE')).status, 403);
  assert.equal((await act(tokens.staff, 'TAKE')).status, 200);
  assert.equal((await act(tokens.staff, 'RESOLVE')).status, 400, 'a summary is required');
  const resolved = await act(tokens.staff, 'RESOLVE', 'Cleared the paper jam');
  assert.equal(resolved.data.status, 'RESOLVED');
  const view = (await api.call('GET', `/tickets/${ids.ticket}`, { token: tokens.anitha })).data;
  assert.ok(view.actions.includes('CONFIRM'));
  assert.equal(view.resolution.summary, 'Cleared the paper jam');
  const closed = await act(tokens.anitha, 'CONFIRM');
  assert.equal(closed.data.status, 'CLOSED');
  assert.deepEqual(closed.data.events.map((e) => e.action).slice(-3), [
    'IN_PROGRESS',
    'RESOLVED',
    'CLOSED',
  ]);
});

test(
  'the form suggests a priority; the employee may change it and the time targets follow',
  { skip },
  async () => {
    const hint = (text) =>
      api.call('POST', '/tickets/suggest', { token: tokens.anitha, body: { text } });
    const submit = (description, priority) =>
      api.call('POST', '/tickets', {
        token: tokens.anitha,
        body: { description, departmentId: ids.it, priority },
      });
    const urgent = await hint('printer not working urgently in ward 5');
    assert.equal(urgent.data.priority.level, 'URGENT');
    assert.deepEqual(urgent.data.priority.reasons, ['Urgent words: urgently']);
    assert.equal(urgent.data.priority.locked, false);

    // Lowered by the employee: kept, with what was suggested, and the targets of the new priority.
    const lowered = await submit('printer not working urgently in ward 5', 'NORMAL');
    assert.equal(lowered.status, 201, JSON.stringify(lowered.data));
    const saved = await Ticket.findById(lowered.data._id).lean();
    assert.equal(saved.priority, 'NORMAL');
    assert.deepEqual(saved.routingDetail.priorityChoice, { suggested: 'URGENT', chosen: 'NORMAL' });
    assert.ok(saved.routingDetail.priorityReasons.includes('Set to NORMAL by the employee'));
    assert.equal(lowered.data.priority, 'NORMAL', 'the employee sees the priority they chose');

    // Raised by the employee: the due times are shorter than for a normal ticket.
    const raised = await submit('printer not printing labels in ward 6', 'URGENT');
    const urgentTicket = await Ticket.findById(raised.data._id).lean();
    assert.equal(urgentTicket.priority, 'URGENT');
    assert.ok(
      urgentTicket.sla.resolutionDueAt < saved.sla.resolutionDueAt,
      'an urgent ticket is due sooner than a normal one',
    );

    // An emergency stays urgent, whatever the employee picks.
    const fire = await hint('smoke coming from the printer in ward 7');
    assert.deepEqual([fire.data.priority.level, fire.data.priority.locked], ['URGENT', true]);
    const kept = await submit('smoke coming from the printer in ward 7', 'NORMAL');
    const emergency = await Ticket.findById(kept.data._id).lean();
    assert.equal(emergency.priority, 'URGENT');
    assert.deepEqual(emergency.routingDetail.priorityChoice, {
      suggested: 'URGENT',
      chosen: 'NORMAL',
    });

    const bad = await submit('printer not printing labels in ward 8', 'WHENEVER');
    assert.equal(bad.status, 400);
  },
);
