// Phase 5 acceptance scenarios through the HTTP API against a real MongoDB: suggest mode,
// switching to automatic routing, triage reasons, overrides and the corpus, reviews, metrics,
// the optional classifier, and a routing failure that must not lose the ticket.
// Skipped unless TEST_MONGO_URI is set. Tests run in order and share state.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuditEvent,
  Category,
  Department,
  RoutingExample,
  RoutingRuleset,
  Setting,
  Ticket,
} from '../src/models.js';
import { skipWithoutMongo, startTestApi } from './support.js';

const skip = skipWithoutMongo;
let api;
const tokens = {};
const ids = {};

// Stands in for an AI classifier; each test sets what it answers.
const classifier = {
  name: 'fake',
  version: '1',
  answer: null,
  calls: 0,
  async classify({ options }) {
    this.calls += 1;
    assert.ok(options.length > 0, 'the classifier is given the allowed categories');
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  },
};

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingClassifier: classifier });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  const itHead = await api.createAccount({ employeeId: 'HODIT', name: 'IT Head', role: 'HOD' });
  const maintHead = await api.createAccount({
    employeeId: 'HODMT',
    name: 'Maintenance Head',
    role: 'HOD',
  });
  await api.createAccount({ employeeId: 'EMP1', name: 'Nurse One' });

  const it = await Department.create({
    name: 'IT',
    code: 'IT',
    receivesTickets: true,
    hod: itHead._id,
  });
  const maint = await Department.create({
    name: 'Maintenance',
    code: 'MAINT',
    receivesTickets: true,
    hod: maintHead._id,
  });
  const his = await Department.create({
    name: 'HIS support',
    code: 'HIS',
    receivesTickets: true,
    hod: itHead._id,
  });
  const hr = await Department.create({
    name: 'HR',
    code: 'HR',
    receivesTickets: true,
    hod: maintHead._id,
  });
  await Category.create([
    {
      code: 'IT-EQ',
      name: 'IT equipment',
      department: it,
      keywords: ['printer', 'not printing', 'computer'],
    },
    { code: 'AC', name: 'Air conditioning', department: maint, keywords: ['ac', 'not cooling'] },
    { code: 'HIS-LIS', name: 'HIS and LIS', department: his, keywords: ['lab report'] },
    { code: 'PAYROLL', name: 'Payroll', department: hr, keywords: ['salary'], autoRoute: false },
  ]);
  Object.assign(ids, { it: it.id, maint: maint.id, his: his.id, hr: hr.id });
  for (const id of ['ADMIN1', 'HODIT', 'HODMT', 'EMP1']) tokens[id] = await api.login(id);
});
after(async () => {
  if (!skip) await api.close();
});

const submit = async (description, extra = {}) => {
  const result = await api.call('POST', '/tickets', {
    token: tokens.EMP1,
    body: { description, ...extra },
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
};
const asAdmin = (method, path, body) => api.call(method, path, { token: tokens.ADMIN1, body });
const detail = async (id) => (await asAdmin('GET', `/tickets/${id}`)).data;

test('by default every ticket waits in triage with the rules suggestion', { skip }, async () => {
  const receipt = await submit('The printer in lab 2 is not working');
  assert.equal(receipt.status, 'TRIAGE');
  assert.equal(receipt.priority, undefined, 'the requester does not see routing details');
  assert.equal(receipt.routingInfo, undefined);

  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.reason, 'SUGGEST_MODE');
  assert.equal(ticket.routingInfo.mode, 'SUGGEST');
  assert.equal(ticket.routingInfo.suggestion.department.name, 'IT');
  assert.deepEqual(ticket.routingInfo.location, ['lab 2']);
  assert.equal(ticket.routingInfo.rulesetVersion, 1);
  assert.equal(ticket.canRoute, true);
  ids.suggested = receipt._id;

  // The typing hint still names the department.
  const hint = await api.call('POST', '/tickets/suggest', {
    token: tokens.EMP1,
    body: { text: 'printer jammed' },
  });
  assert.equal(hint.data.department.name, 'IT');
});

test(
  'accepting the suggestion assigns the ticket and adds a corpus example',
  { skip },
  async () => {
    const routed = await asAdmin('PATCH', `/tickets/${ids.suggested}/route`, {
      departmentId: ids.it,
    });
    assert.equal(routed.status, 200, JSON.stringify(routed.data));
    assert.equal(routed.data.status, 'ASSIGNED');
    assert.equal(routed.data.category.name, 'IT equipment', 'the suggested category is kept');
    const stored = await Ticket.findById(ids.suggested);
    assert.ok(stored.firstAssignedAt);
    const example = await RoutingExample.findOne({ ticket: ids.suggested });
    assert.equal(example.source, 'TRIAGE');
    assert.equal(String(example.department), ids.it);

    const again = await asAdmin('PATCH', `/tickets/${ids.suggested}/route`, {
      departmentId: ids.it,
    });
    assert.equal(again.status, 409, 'routing to the same owner again is refused');
  },
);

test('routing settings need a reason, are audited and publish a version', { skip }, async () => {
  const noReason = await asAdmin('PUT', '/routing/settings', { settings: { mode: 'AUTO' } });
  assert.equal(noReason.status, 400);
  const bad = await asAdmin('PUT', '/routing/settings', {
    settings: { minLead: 0 },
    reason: 'x y z',
  });
  assert.equal(bad.status, 400);

  const saved = await asAdmin('PUT', '/routing/settings', {
    settings: { mode: 'AUTO' },
    reason: 'Pilot owners reviewed 50 tickets',
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.settings.mode, 'AUTO');
  assert.equal(saved.data.version, 2);
  assert.equal(saved.data.versions[0].createdBy, 'Admin');
  assert.equal(saved.data.versions[0].reason, 'Pilot owners reviewed 50 tickets');
  const audit = await AuditEvent.findOne({ action: 'ROUTING_SETTINGS_UPDATED' });
  assert.deepEqual(audit.changes.mode, { from: 'SUGGEST', to: 'AUTO' });

  const forbidden = await api.call('GET', '/routing', { token: tokens.HODIT });
  assert.equal(forbidden.status, 403, 'only admins see the routing controls');
});

test(
  'in automatic mode clear tickets are assigned and unclear ones explained',
  { skip },
  async () => {
    const clear = await submit('AC in ICU not cooling, patient waiting', { serviceStopped: 'YES' });
    assert.equal(clear.status, 'ASSIGNED');
    assert.equal(clear.department.name, 'Maintenance');
    const clearDetail = await detail(clear._id);
    assert.equal(clearDetail.priority, 'URGENT', 'urgency raises the priority');
    assert.equal(clearDetail.routingInfo.rulesetVersion, 2);
    const hodView = await api.call('GET', `/tickets/${clear._id}`, { token: tokens.HODMT });
    assert.equal(hodView.data.priority, 'URGENT', 'the receiving HoD sees the priority');
    ids.auto = clear._id;

    const tie = await detail((await submit('lab report not printing'))._id);
    assert.equal(tie.status, 'TRIAGE');
    assert.equal(tie.routingInfo.reason, 'AMBIGUOUS');
    assert.deepEqual(tie.routingInfo.candidates.map((c) => c.departmentName).sort(), [
      'HIS support',
      'IT',
    ]);

    const two = await detail((await submit('Printer jammed and the AC is not cooling'))._id);
    assert.equal(two.routingInfo.reason, 'MULTIPLE_ISSUES');
    assert.equal(two.routingInfo.issues, 2);

    const payroll = await detail((await submit('My salary for November is wrong'))._id);
    assert.equal(payroll.routingInfo.reason, 'MANUAL_CATEGORY');
    assert.equal(payroll.routingInfo.suggestion.department.name, 'HR');

    const queue = await api.call('GET', '/tickets?scope=queue&status=TRIAGE', {
      token: tokens.ADMIN1,
    });
    assert.ok(
      queue.data.every((t) => t.routingDetail?.reason),
      'the queue shows triage reasons',
    );
  },
);

test('changing an automatic assignment is an override with a reason', { skip }, async () => {
  const noReason = await asAdmin('PATCH', `/tickets/${ids.auto}/route`, { departmentId: ids.it });
  assert.equal(noReason.status, 400);
  const moved = await asAdmin('PATCH', `/tickets/${ids.auto}/route`, {
    departmentId: ids.it,
    reason: 'It is the server room AC, IT owns it',
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.department.name, 'IT');
  assert.equal(moved.data.category, undefined, 'a category of another department is not kept');
  const event = moved.data.events.at(-1);
  assert.equal(event.action, 'ROUTED');
  assert.match(event.note, /Maintenance → IT\. It is the server room AC/);
  assert.equal(moved.data.routingInfo.overridden, true);
  assert.equal((await RoutingExample.findOne({ ticket: ids.auto })).source, 'OVERRIDE');
});

test('a category change publishes a version that records who made it', { skip }, async () => {
  const category = await Category.findOne({ code: 'IT-EQ' });
  const updated = await asAdmin('PATCH', `/categories/${category.id}`, {
    keywords: ['printer', 'not printing', 'computer', 'scanner'],
    priority: 'HIGH',
  });
  assert.equal(updated.status, 200);
  const latest = await RoutingRuleset.findOne().sort({ version: -1 }).populate('createdBy', 'name');
  assert.equal(latest.version, 3);
  assert.equal(latest.createdBy.name, 'Admin');
  assert.equal(latest.reason, 'Category IT-EQ updated');
  const scanner = await detail((await submit('The scanner at the counter is broken'))._id);
  assert.equal(scanner.status, 'ASSIGNED');
  assert.equal(scanner.priority, 'HIGH', 'the category priority applies');

  const unchanged = await asAdmin('GET', '/routing');
  assert.equal(unchanged.data.version, 3, 'reading the rules does not publish a new version');
});

test('the review sample records verdicts and feeds the corpus', { skip }, async () => {
  const sample = await asAdmin('GET', '/routing/review?kind=AUTO&days=30&size=10');
  assert.equal(sample.status, 200);
  const scanner = sample.data.find((t) => t.description.includes('scanner'));
  assert.ok(scanner, 'an unreviewed automatic ticket is offered');
  const wrong = await asAdmin('POST', `/routing/review/${scanner._id}`, {
    departmentId: ids.maint,
    note: 'Scanner power socket',
  });
  assert.deepEqual(wrong.data, { verdict: 'WRONG' });
  assert.equal((await RoutingExample.findOne({ ticket: scanner._id })).source, 'REVIEW');
  const again = await asAdmin('GET', '/routing/review?kind=AUTO&days=30&size=10');
  assert.ok(
    !again.data.some((t) => t._id === scanner._id),
    'reviewed tickets are not offered again',
  );
});

test(
  'metrics count automatic routing, triage reasons, overrides and agreement',
  { skip },
  async () => {
    const { data } = await asAdmin('GET', '/routing/metrics?days=30');
    assert.equal(data.total, 6);
    assert.equal(data.autoRouted, 2);
    assert.equal(data.triaged, 4);
    assert.deepEqual(data.triageReasons, {
      SUGGEST_MODE: 1,
      AMBIGUOUS: 1,
      MULTIPLE_ISSUES: 1,
      MANUAL_CATEGORY: 1,
    });
    assert.equal(data.overrides, 1);
    assert.equal(data.checkedAuto, 2);
    assert.equal(data.wrongOwner, 2);
    assert.equal(data.suggestionAgreementPercent, 100);
    assert.equal(data.timeToFirstAssignment.triaged.count, 1);
    assert.equal((await asAdmin('GET', '/routing/metrics?days=5')).status, 400);
  },
);

test(
  'the corpus imports from CSV and is scored against current and draft rules',
  { skip },
  async () => {
    const csv = [
      'text,department,category,note',
      'printer not printing,IT,IT-EQ,',
      'AC not cooling in ward 3,MAINT,,',
      'lab report missing,HIS,,',
      'computer and ac broken,IT,,',
      'nothing useful,NOPE,,',
      'printer not printing,IT,,',
    ].join('\n');
    const imported = await asAdmin('POST', '/routing/examples/import', { csv });
    assert.equal(imported.status, 200, JSON.stringify(imported.data));
    assert.equal(imported.data.added, 4);
    assert.deepEqual(
      imported.data.problems.map((p) => p.line),
      [6, 7],
    );

    const evaluated = await asAdmin('POST', '/routing/evaluate', {});
    assert.equal(evaluated.status, 200);
    // 4 imported + 3 from triage, override and review.
    assert.equal(evaluated.data.current.total, 7);
    assert.ok(evaluated.data.rows.some((row) => row.text === 'computer and ac broken'));
    const draft = await asAdmin('POST', '/routing/evaluate', { settings: { minScore: 3 } });
    assert.ok(draft.data.draft.triage > draft.data.current.triage, 'a stricter draft triages more');

    const exported = await api.call('GET', '/routing/examples.csv', { token: tokens.ADMIN1 });
    // fetch drops the byte-order mark when decoding the text.
    assert.match(exported.data, /^\uFEFF?text,department,category,source,note/);
    assert.match(exported.data, /lab report missing,HIS,,IMPORT,/);

    const tried = await asAdmin('POST', '/routing/test', { text: 'printer in OT not working' });
    assert.equal(tried.data.decision, 'AUTO');
    assert.equal(tried.data.wouldAssign, true);
    assert.deepEqual(tried.data.location, ['ot']);
  },
);

test(
  'the classifier only suggests, and its answer is checked against the masters',
  { skip },
  async () => {
    await asAdmin('PUT', '/routing/settings', {
      settings: { classifier: { enabled: true } },
      reason: 'Trial of the classifier adapter',
    });
    classifier.answer = {
      category_code: 'AC',
      department_code: 'MAINT',
      confidence: 0.9,
      rationale: 'cooling',
    };
    const helped = await detail((await submit('It is far too warm in the waiting area'))._id);
    assert.equal(helped.status, 'TRIAGE', 'a classifier never assigns a ticket');
    assert.equal(helped.routingInfo.reason, 'NO_MATCH');
    assert.equal(helped.routingInfo.suggestion.source, 'CLASSIFIER');
    assert.equal(helped.routingInfo.suggestion.department.name, 'Maintenance');

    classifier.answer = { category_code: 'AC', department_code: 'Facilities', confidence: 0.99 };
    const refused = await detail((await submit('Something odd with the room temperature'))._id);
    assert.equal(refused.routingInfo.suggestion, undefined);
    assert.equal(refused.routingInfo.classifier.problem, 'DEPARTMENT_MISMATCH');

    classifier.answer = { category_code: 'PAYROLL', department_code: 'HR' };
    const sensitive = await detail((await submit('Question about my deductions this month'))._id);
    assert.equal(sensitive.routingInfo.classifier.problem, 'MANUAL_CATEGORY');

    classifier.answer = new Error('provider down');
    const down = await submit('Some other unclear request here');
    assert.equal(down.status, 'TRIAGE', 'a failing classifier does not stop the ticket');

    const calls = classifier.calls;
    await submit('printer jammed again');
    assert.equal(classifier.calls, calls, 'a clear rule match does not ask the classifier');
  },
);

test('a routing failure keeps the ticket and sends it to triage', { skip }, async () => {
  await Setting.updateOne({ _id: 'routing.settings' }, { $set: { 'value.variants': 'broken' } });
  const receipt = await submit('printer not working', { serviceStopped: 'YES' });
  assert.equal(receipt.status, 'TRIAGE');
  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.reason, 'ERROR');
  assert.equal(ticket.priority, 'HIGH');
});
