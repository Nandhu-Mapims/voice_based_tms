// Phase 3 acceptance scenarios through the HTTP API against a real MongoDB: account activation,
// reset, lockout, password change, and ticket intake (duplicate taps, visibility, attachments).
// Skipped unless TEST_MONGO_URI is set (see README). Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { AccessCode, AuditEvent, Category, Department, Employee, Ticket } from '../src/models.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
const NEW_PASSWORD = 'my new pass phrase 42';
let api;
let admin;
const ids = {};
const tokens = {};

before(async () => {
  if (skip) return;
  api = await startTestApi({
    env: { LOGIN_LOCKOUT_THRESHOLD: '3', LOGIN_RATE_LIMIT_PER_ACCOUNT: '50' },
    routingMode: 'AUTO',
  });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  admin = await api.login('ADMIN1');

  const nursing = await Department.create({ name: 'Nursing', code: 'NUR' });
  const hod = await api.createAccount({ employeeId: 'HOD1', name: 'IT Head', role: 'HOD' });
  const it = await Department.create({
    name: 'Information Technology',
    code: 'IT',
    receivesTickets: true,
    hod: hod._id,
    serviceHours: 'Mon–Sat 8:00–20:00',
  });
  await Category.create({
    code: 'PRINTER',
    name: 'Printer',
    keywords: ['printer'],
    department: it,
  });
  ids.nursing = nursing.id;
  tokens.hod = await api.login('HOD1');

  // As after an HR import: no password, so no sign-in until activated.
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

const issueCode = async (employee) => {
  const result = await api.call('POST', `/employees/${employee}/access-code`, {
    token: admin,
    body: { reason: 'New joiner' },
  });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
};
const activate = (employeeId, code, newPassword = NEW_PASSWORD) =>
  api.call('POST', '/auth/activate', { body: { employeeId, code, newPassword } });
const login = (employeeId, password) =>
  api.call('POST', '/auth/login', { body: { employeeId, password } });

test('an imported employee activates the account with a one-time code', { skip }, async () => {
  assert.equal((await login('3001', NEW_PASSWORD)).status, 401, 'no password yet');

  const issued = await issueCode(ids.anitha);
  assert.equal(issued.purpose, 'ACTIVATE');
  assert.match(issued.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const stored = await AccessCode.findOne({ employee: ids.anitha }).lean();
  assert.ok(!JSON.stringify(stored).includes(issued.code.replace('-', '')), 'only a hash is kept');

  const weak = await activate('3001', issued.code, 'short');
  assert.equal(weak.status, 400);
  assert.match(weak.data.error, /12 to 200/);
  assert.equal((await activate('3001', 'AAAA-AAAA')).status, 400);
  const unknown = await activate('9999', issued.code);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.data.error, (await activate('3001', 'AAAA-AAAA')).data.error, 'same error');

  // Typed in lower case with spaces, as people do on phones.
  const ok = await activate('3001', issued.code.toLowerCase().replace('-', ' '));
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(
    { name: ok.data.user.name, department: ok.data.user.department },
    { name: 'Anitha R', department: 'Nursing' },
  );
  tokens.anitha = ok.data.token;
  assert.equal((await activate('3001', issued.code, 'another long passphrase')).status, 400);
  assert.equal((await login('3001', NEW_PASSWORD)).status, 200);

  const me = await api.call('GET', '/me', { token: tokens.anitha });
  assert.equal(me.data.employeeId, '3001');
  assert.equal(me.data.department, 'Nursing');

  const detail = await api.call('GET', `/employees/${ids.anitha}`, { token: admin });
  assert.equal(detail.data.activated, true);
  assert.equal(detail.data.accessCode, null);
  assert.ok(detail.data.history.some((h) => h.action === 'ACCOUNT_ACTIVATED'));
});

test(
  'a reset code is burnt after five wrong tries and a reset ends old sessions',
  { skip },
  async () => {
    const burnt = await issueCode(ids.anitha);
    assert.equal(burnt.purpose, 'RESET');
    for (let i = 0; i < 5; i++) assert.equal((await activate('3001', 'BBBB-CCCC')).status, 400);
    assert.equal((await activate('3001', burnt.code, 'a fresh passphrase 1')).status, 400);
    assert.equal(await AccessCode.countDocuments({ employee: ids.anitha }), 0);

    const issued = await issueCode(ids.anitha);
    const reset = await activate('3001', issued.code, 'a fresh passphrase 2');
    assert.equal(reset.status, 200);
    assert.equal((await api.call('GET', '/me', { token: tokens.anitha })).status, 401);
    tokens.anitha = reset.data.token;
    assert.equal((await api.call('GET', '/me', { token: tokens.anitha })).status, 200);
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

test('admins print activation codes for a department; others cannot', { skip }, async () => {
  const denied = await api.call('POST', '/employees/access-codes', {
    token: tokens.anitha,
    body: { department: ids.nursing },
  });
  assert.equal(denied.status, 403);
  const batch = await api.call('POST', '/employees/access-codes', {
    token: admin,
    body: { department: ids.nursing },
  });
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  // Anitha has activated, so only the two who have not are included.
  assert.deepEqual(
    batch.data.codes.map((c) => [c.employeeId, c.department]),
    [
      ['3002', 'Nursing'],
      ['3003', 'Nursing'],
    ],
  );
  const kumar = batch.data.codes[0];
  assert.equal((await activate('3002', kumar.code)).status, 200);
});

test('a deactivated employee cannot use an unused code', { skip }, async () => {
  const lakshmi = await Employee.findOne({ employeeId: '3003' });
  const issued = await issueCode(lakshmi.id);
  await api.call('PATCH', `/employees/${lakshmi.id}`, {
    token: admin,
    body: { active: false, reason: 'Left' },
  });
  assert.equal((await activate('3003', issued.code)).status, 400);
  assert.equal(await AccessCode.countDocuments({ employee: lakshmi._id }), 0);
});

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
      body: { text: 'printer not working' },
    });
    assert.deepEqual(hint.data, {
      department: { name: 'Information Technology' },
      category: { name: 'Printer' },
      privacy: [],
    });
    const none = await api.call('POST', '/tickets/suggest', {
      token: tokens.anitha,
      body: { text: 'something odd for UHID 12345678' },
    });
    assert.deepEqual(none.data, { department: null, privacy: ['RECORD_NUMBER'] });
    assert.equal(await Ticket.countDocuments(), before);
  },
);

test('ticket lists and details are limited to the people involved', { skip }, async () => {
  const mine = await api.call('GET', '/tickets?scope=mine', { token: tokens.anitha });
  assert.equal(mine.data.length, 2);
  // Anyone may hold delegated work, so the queue answers everyone, with only their own work.
  const empty = await api.call('GET', '/tickets?scope=queue', { token: tokens.anitha });
  assert.deepEqual(empty.data, []);
  const queue = await api.call('GET', '/tickets?scope=queue&view=open', { token: tokens.hod });
  assert.deepEqual(
    queue.data.map((t) => t._id),
    [ids.ticket],
  );

  const path = `/tickets/${ids.ticket}`;
  assert.equal((await api.call('GET', path, { token: tokens.anitha })).status, 200);
  assert.equal((await api.call('GET', path, { token: tokens.hod })).status, 200);
  assert.equal((await api.call('GET', path, { token: admin })).status, 200);
  assert.equal((await api.call('GET', path, { token: tokens.other })).status, 404);
  assert.equal((await api.call('GET', '/tickets/not-an-id', { token: tokens.other })).status, 404);

  const asHod = (await api.call('GET', path, { token: tokens.hod })).data;
  assert.ok(asHod.actions.includes('START'));
  assert.ok(!asHod.actions.includes('CONFIRM'));
  const asRequester = (await api.call('GET', path, { token: tokens.anitha })).data;
  assert.ok(!asRequester.actions.includes('START'));
  assert.equal(asRequester.priority, undefined, 'priority is for the department');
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
  const internal = await upload(tokens.hod, PNG, 'hod.png', 'image/png', true);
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
  const download = await api.call('GET', file, { token: tokens.hod, raw: true });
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
  const hodView = (await api.call('GET', `/tickets/${ids.ticket}`, { token: tokens.hod })).data;
  assert.equal(hodView.attachments.length, 4);
  const hidden = `${path}/${internal.data.fileId}`;
  assert.equal((await api.call('GET', hidden, { token: tokens.anitha })).status, 404);
  assert.equal(detail.events.filter((e) => e.action === 'ATTACHMENT_ADDED').length, 3);
});

test('the requester confirms closure once the HoD resolves the ticket', { skip }, async () => {
  const path = `/tickets/${ids.ticket}/actions`;
  const act = (token, action, text) => api.call('POST', path, { token, body: { action, text } });
  assert.equal((await act(tokens.anitha, 'START')).status, 403);
  assert.equal((await act(tokens.hod, 'START')).status, 200);
  assert.equal((await act(tokens.hod, 'RESOLVE')).status, 400, 'a summary is required');
  const resolved = await act(tokens.hod, 'RESOLVE', 'Cleared the paper jam');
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
