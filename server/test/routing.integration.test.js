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
  summaries: 0,
  async summarize({ text }) {
    this.summaries += 1;
    return `Summary of ${text.length} characters.`;
  },
};

before(async () => {
  if (skip) return;
  api = await startTestApi({ routingClassifier: classifier });
  await api.createAccount({ employeeId: 'ADMIN1', name: 'Admin', role: 'ADMIN' });
  await api.createAccount({ employeeId: 'EMP1', name: 'Nurse One' });

  const it = await Department.create({ name: 'IT', code: 'IT', receivesTickets: true });
  const maint = await Department.create({
    name: 'Maintenance',
    code: 'MAINT',
    receivesTickets: true,
  });
  // HIS support is staffed by IT's people, HR by Maintenance's (test shortcuts).
  const his = await Department.create({
    name: 'HIS support',
    code: 'HIS',
    receivesTickets: true,
    staffDepartments: [it._id],
  });
  const hr = await Department.create({
    name: 'HR',
    code: 'HR',
    receivesTickets: true,
    staffDepartments: [maint._id],
  });
  await api.createAccount({ employeeId: 'ITA', name: 'IT Staff', department: it._id });
  await api.createAccount({ employeeId: 'MTA', name: 'Maintenance Staff', department: maint._id });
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
  for (const id of ['ADMIN1', 'ITA', 'MTA', 'EMP1']) tokens[id] = await api.login(id);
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
  assert.equal(receipt.priority, 'NORMAL', 'the requester sees the priority, not the routing');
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
    assert.equal(again.status, 409, 'routing to the same department again is refused');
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

  const forbidden = await api.call('GET', '/routing', { token: tokens.ITA });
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
    const staffView = await api.call('GET', `/tickets/${clear._id}`, { token: tokens.MTA });
    assert.equal(
      staffView.data.priority,
      'URGENT',
      "the receiving department's staff see the priority",
    );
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

    const queue = await api.call('GET', '/tickets?scope=queue&view=triage', {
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
    // A category routed by people is still suggested; the ticket waits for a person.
    assert.equal(sensitive.status, 'TRIAGE');
    assert.equal(sensitive.routingInfo.suggestion.department.name, 'HR');
    assert.equal(sensitive.routingInfo.suggestion.source, 'CLASSIFIER');

    classifier.answer = new Error('provider down');
    const down = await submit('Some other unclear request here');
    assert.equal(down.status, 'TRIAGE', 'a failing classifier does not stop the ticket');

    const calls = classifier.calls;
    await submit('printer jammed again in ward 3');
    assert.equal(
      classifier.calls,
      calls,
      'a clear rule match with a place does not ask the classifier',
    );
  },
);

test(
  'when the rules are unsure the intake form shows the AI suggestion, which the employee confirms',
  { skip },
  async () => {
    const hint = (text) =>
      api.call('POST', '/tickets/suggest', { token: tokens.EMP1, body: { text } });
    // A Tamil-script report the keyword rules cannot read (classifier still switched on).
    classifier.answer = {
      category_code: 'AC',
      department_code: 'MAINT',
      confidence: 0.8,
      rationale: 'The room is too hot',
      location: 'Waiting hall',
    };
    const text = 'வெயிட்டிங் ஹால்ல ரொம்ப சூடா இருக்கு';
    const ai = await hint(text);
    assert.equal(ai.status, 200);
    assert.equal(ai.data.source, 'AI');
    assert.equal(ai.data.department.name, 'Maintenance');
    assert.equal(ai.data.category.name, 'Air conditioning');
    assert.deepEqual(ai.data.location, ['Waiting hall']);
    assert.equal(ai.data.aiUnavailable, undefined);

    // The AI is busy: no department, and the form is told it may ask again in a moment.
    const answer = classifier.answer;
    classifier.answer = new Error('provider busy');
    const busy = await hint('வரவேற்பு அறையில் ஏதோ பிரச்சனை இருக்கு');
    assert.equal(busy.status, 200);
    assert.equal(busy.data.department, null);
    assert.equal(busy.data.aiUnavailable, true);
    classifier.answer = answer;

    // Submitting the same text with the suggested department counts as agreeing with it.
    const ticket = await detail((await submit(text, { departmentId: ai.data.department._id }))._id);
    assert.equal(ticket.status, 'ASSIGNED');
    assert.equal(ticket.routingInfo.chosen.agreed, true);
    assert.equal(ticket.routingInfo.suggestion.source, 'CLASSIFIER');
    assert.equal(ticket.category.name, 'Air conditioning');
    assert.equal(ticket.routingInfo.classifier.location, 'Waiting hall');

    // A rule match the classifier agrees with keeps the rules' department; the classifier may
    // still supply the place.
    classifier.answer = { category_code: 'IT-EQ', department_code: 'IT', location: 'OPD' };
    const rules = await hint('printer jammed again today');
    assert.equal(rules.data.source, 'RULES');
    assert.equal(rules.data.department.name, 'IT');
    assert.deepEqual(rules.data.location, ['OPD']);

    // When the classifier, which read the whole text, points elsewhere, its department is shown
    // (keywords miss "the printer is fine"); the ticket keeps it as the suggestion.
    classifier.answer = {
      category_code: 'AC',
      department_code: 'MAINT',
      confidence: 0.9,
      rationale: 'The AC is the problem',
      location: 'Pharmacy',
    };
    const other = 'the printer is fine, it is the cooling that has stopped';
    const overruled = await hint(other);
    assert.equal(overruled.data.source, 'AI');
    assert.equal(overruled.data.department.name, 'Maintenance');
    // The keywords' department is offered too, so the employee chooses between the readings.
    assert.equal(overruled.data.alternative.name, 'IT');
    assert.equal(overruled.data.alternative.category.name, 'IT equipment');
    assert.equal(rules.data.alternative, undefined, 'no alternative when both agree');
    const kept = await detail(
      (await submit(other, { departmentId: overruled.data.department._id }))._id,
    );
    assert.equal(kept.routingInfo.suggestion.source, 'CLASSIFIER');
    assert.equal(kept.routingInfo.chosen.agreed, true);
    // Without a choice it waits in triage, even when automatic routing would have assigned it.
    const waiting = await detail((await submit(other))._id);
    assert.equal(waiting.status, 'TRIAGE');
    assert.equal(waiting.routingInfo.reason, 'AI_DISAGREES');
    assert.equal(waiting.routingInfo.suggestion.department.name, 'Maintenance');
    classifier.answer = { category_code: 'IT-EQ', department_code: 'IT' };
    // Place words the rules found in Tamil script give way to the classifier's English place.
    classifier.answer = { category_code: 'IT-EQ', department_code: 'IT', location: 'Third floor' };
    const tamil = await hint('மூணாவது மாடி printer jammed');
    assert.equal(tamil.data.source, 'RULES');
    assert.deepEqual(tamil.data.location, ['Third floor']);

    // Text that seems to hold patient details stays with the rules.
    const calls = classifier.calls;
    const flagged = await hint('Too warm in the room of patient Mrs. Lakshmi');
    assert.deepEqual(flagged.data.privacy, ['PATIENT_NAME']);
    assert.equal(flagged.data.source, undefined);
    assert.equal(
      classifier.calls,
      calls,
      'possible patient details are not sent to the classifier',
    );
  },
);

test(
  'a report that sounds like an emergency shows whom to call and is marked urgent',
  { skip },
  async () => {
    const hint = (text) =>
      api.call('POST', '/tickets/suggest', { token: tokens.EMP1, body: { text } });
    const refused = await asAdmin('PUT', '/routing/emergency', {
      settings: { contacts: [{ label: 'Fire', phone: 'ring' }] },
      reason: 'Numbers from the safety officer',
    });
    assert.equal(refused.status, 400);
    const saved = await asAdmin('PUT', '/routing/emergency', {
      settings: { message: 'Stay with the patient.', contacts: [{ label: 'Fire', phone: '2222' }] },
      reason: 'Numbers from the safety officer',
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data.emergency.contacts, [{ label: 'Fire', phone: '2222' }]);
    assert.equal(await AuditEvent.countDocuments({ action: 'EMERGENCY_SETTINGS_UPDATED' }), 1);
    const employee = await api.call('PUT', '/routing/emergency', {
      token: tokens.EMP1,
      body: { settings: { contacts: [] }, reason: 'mine' },
    });
    assert.equal(employee.status, 403);

    // Emergency words: the numbers come with the hint, whatever the department.
    const smoke = await hint('Smoke is coming out of the printer');
    assert.deepEqual(smoke.data.emergency, {
      terms: ['smoke'],
      ai: false,
      message: 'Stay with the patient.',
      contacts: [{ label: 'Fire', phone: '2222' }],
    });
    assert.equal(smoke.data.department.name, 'IT');
    assert.equal((await hint('printer jammed again today')).data.emergency, null);

    // The classifier may call an emergency the rules missed; the ticket becomes urgent.
    classifier.answer = {
      category_code: null,
      confidence: 0.4,
      location: '',
      emergency: true,
      rationale: 'Possible danger',
    };
    const text = 'Somebody is shouting and hitting people near the waiting chairs area';
    const ai = await hint(text);
    assert.equal(ai.data.emergency.ai, true);
    const receipt = await submit(text);
    assert.equal(receipt.routingInfo, undefined, 'the requester sees no routing details');
    const ticket = await detail(receipt._id);
    assert.equal(ticket.priority, 'URGENT');
    assert.deepEqual(ticket.routingInfo.emergency, { terms: [], ai: true });
    assert.ok(ticket.routingInfo.priorityReasons.includes('Emergency (AI classifier)'));
  },
);

test('the intake form lists departments with staff and what each handles', { skip }, async () => {
  await Department.create({ name: 'Housekeeping', code: 'HK', receivesTickets: true });
  const { status, data } = await api.call('GET', '/tickets/departments', { token: tokens.EMP1 });
  assert.equal(status, 200);
  const names = data.map((d) => d.name);
  assert.ok(!names.includes('Housekeeping'), 'a department with no staff is not offered');
  assert.deepEqual(data.find((d) => d.name === 'IT').handles, ['IT equipment']);
  const hint = await api.call('POST', '/tickets/suggest', {
    token: tokens.EMP1,
    body: { text: 'printer jammed again' },
  });
  assert.equal(hint.data.department._id, ids.it, 'the form can match the hint to the list');
});

test('the department the employee confirms gets the ticket at once', { skip }, async () => {
  await asAdmin('PUT', '/routing/settings', {
    settings: { mode: 'SUGGEST' },
    reason: 'employee choice works in either mode',
  });
  const receipt = await submit('The printer in ward 5 is not printing', { departmentId: ids.it });
  assert.equal(receipt.status, 'ASSIGNED');
  assert.equal(receipt.department.name, 'IT');
  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.decision, 'EMPLOYEE');
  assert.deepEqual(ticket.routingInfo.chosen, {
    department: { _id: ids.it, name: 'IT' },
    agreed: true,
  });
  assert.equal(ticket.category.name, 'IT equipment');
  assert.ok(ticket.sla.resolutionDueAt, 'the clocks start as for any assignment');
  assert.equal((await Ticket.findById(receipt._id)).routing, 'EMPLOYEE');
});

test('a department the employee picks instead of the suggestion is used', { skip }, async () => {
  const receipt = await submit('The printer near the pharmacy is not printing', {
    departmentId: ids.maint,
  });
  assert.equal(receipt.status, 'ASSIGNED');
  assert.equal(receipt.department.name, 'Maintenance');
  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.chosen.agreed, false);
  assert.equal(ticket.routingInfo.suggestion.department.name, 'IT', 'the rules view is kept');
  ids.chosenElsewhere = receipt._id;

  // Moving it later counts against the employee's choice, like an automatic override.
  const moved = await asAdmin('PATCH', `/tickets/${receipt._id}/route`, {
    departmentId: ids.it,
    reason: 'Printers are IT work',
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal((await detail(receipt._id)).routingInfo.overridden, true);
  const metrics = (await asAdmin('GET', '/routing/metrics?days=30')).data;
  assert.ok(metrics.employeeRouted >= 2);
  assert.ok(metrics.employeeMoved >= 1);
});

test(
  'a department that handles only restricted work keeps the ticket restricted',
  { skip },
  async () => {
    await Category.updateOne({ code: 'PAYROLL' }, { restricted: true });
    const receipt = await submit('Question about my leave balance this month', {
      departmentId: ids.hr,
    });
    await Category.updateOne({ code: 'PAYROLL' }, { restricted: false });
    assert.equal(receipt.status, 'ASSIGNED');
    assert.equal((await Ticket.findById(receipt._id)).restricted, true);
  },
);

test('a chosen department without staff sends the ticket to triage', { skip }, async () => {
  const housekeeping = await Department.findOne({ code: 'HK' });
  const receipt = await submit('The corridor floor near ward 2 needs cleaning', {
    departmentId: housekeeping.id,
  });
  assert.equal(receipt.status, 'TRIAGE');
  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.reason, 'NO_OWNER');
  assert.equal(ticket.routingInfo.chosen.department.name, 'Housekeeping');
});

test('an unknown, inactive or non-receiving department is refused', { skip }, async () => {
  const home = await Department.create({ name: 'Nursing', code: 'NUR', receivesTickets: false });
  for (const departmentId of ['nope', '0123456789abcdef01234567', home.id]) {
    const result = await api.call('POST', '/tickets', {
      token: tokens.EMP1,
      body: { description: 'The printer is not printing at all', departmentId },
    });
    assert.equal(result.status, 400, departmentId);
    assert.equal(result.data.code, 'BAD_DEPARTMENT');
  }
});

test('a routing failure keeps the ticket and sends it to triage', { skip }, async () => {
  await Setting.updateOne({ _id: 'routing.settings' }, { $set: { 'value.variants': 'broken' } });
  const receipt = await submit('printer not working', { serviceStopped: 'YES' });
  assert.equal(receipt.status, 'TRIAGE');
  const ticket = await detail(receipt._id);
  assert.equal(ticket.routingInfo.reason, 'ERROR');
  assert.equal(ticket.priority, 'HIGH');
  await Setting.updateOne({ _id: 'routing.settings' }, { $unset: { 'value.variants': '' } });
});

test(
  'one report for several departments becomes linked tickets, one per department',
  { skip },
  async () => {
    // The form suggests a ticket for each separate problem the classifier (or the rules) find.
    await asAdmin('PUT', '/routing/settings', {
      settings: { classifier: { enabled: true } },
      reason: 'Classifier on for the linked-ticket test',
    });
    classifier.answer = {
      category_code: 'IT-EQ',
      department_code: 'IT',
      also: [
        { category_code: 'AC', department_code: 'MAINT' },
        { category_code: 'IT-EQ', department_code: 'IT' },
      ],
      location: 'Billing counter',
    };
    const text = 'The billing printer is jammed and the AC there is not cooling at all';
    const hint = await api.call('POST', '/tickets/suggest', { token: tokens.EMP1, body: { text } });
    assert.equal(hint.data.department.name, 'IT');
    assert.deepEqual(
      hint.data.more.map((d) => [d.name, d.category?.name]),
      [['Maintenance', 'Air conditioning']],
      'one extra suggestion per other department',
    );

    const body = {
      description: text,
      clientRequestId: 'linked-report-0001',
      departmentId: ids.it,
      alsoDepartmentIds: [ids.maint, ids.maint, ids.it],
    };
    const first = await api.call('POST', '/tickets', { token: tokens.EMP1, body });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.department.name, 'IT');
    assert.equal(first.data.linked.length, 1);
    const [link] = first.data.linked;
    assert.equal(link.department, 'Maintenance');
    assert.ok(link._id, 'the requester may open every ticket of the report');

    const maintTicket = await Ticket.findById(link._id);
    assert.equal(maintTicket.status, 'ASSIGNED');
    assert.equal(String(maintTicket.group), first.data._id);
    assert.equal(maintTicket.routingDetail.chosen.agreed, true, 'it was suggested');
    assert.equal(maintTicket.description, text);

    // A repeated submit returns the same tickets.
    const again = await api.call('POST', '/tickets', { token: tokens.EMP1, body });
    assert.equal(again.status, 200);
    assert.equal(again.data._id, first.data._id);
    assert.equal(await Ticket.countDocuments({ group: maintTicket.group }), 2);

    // A linked ticket lost between the two saves is created by the retry.
    await Ticket.deleteOne({ _id: link._id });
    const repaired = await api.call('POST', '/tickets', { token: tokens.EMP1, body });
    assert.equal(repaired.status, 200);
    assert.equal(repaired.data.linked.length, 1);
    assert.equal(await Ticket.countDocuments({ group: maintTicket.group }), 2);

    // IT's staff see that Maintenance has its part, without opening it.
    const itView = await api.call('GET', `/tickets/${first.data._id}`, { token: tokens.ITA });
    assert.deepEqual(
      itView.data.linked.map((l) => [l.department, Boolean(l._id)]),
      [['Maintenance', false]],
    );

    const tooMany = await api.call('POST', '/tickets', {
      token: tokens.EMP1,
      body: {
        description: text,
        departmentId: ids.it,
        alsoDepartmentIds: [ids.maint, ids.his, ids.hr],
      },
    });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.data.code, 'TOO_MANY_DEPARTMENTS');
    const notList = await api.call('POST', '/tickets', {
      token: tokens.EMP1,
      body: { description: text, alsoDepartmentIds: ids.maint },
    });
    assert.equal(notList.status, 400);
  },
);

test(
  'a short English summary, only while the AI is on and never with patient details',
  { skip },
  async () => {
    const summary = (text) =>
      api.call('POST', '/tickets/summary', { token: tokens.EMP1, body: { text } });
    await asAdmin('PUT', '/routing/settings', {
      settings: { classifier: { enabled: false } },
      reason: 'Summary off with the AI',
    });
    const before = classifier.summaries;
    const off = await summary('மின்விசிறி ஓடவில்லை, வார்டு 3');
    assert.equal(off.status, 200);
    assert.deepEqual(off.data, { summary: null, reason: 'UNAVAILABLE' });

    await asAdmin('PUT', '/routing/settings', {
      settings: { classifier: { enabled: true } },
      reason: 'Summary on with the AI',
    });
    const on = await summary('மின்விசிறி ஓடவில்லை, வார்டு 3');
    assert.match(on.data.summary, /^Summary of \d+ characters\.$/);

    const flagged = await summary('Too warm in the room of patient Mrs. Lakshmi');
    assert.deepEqual(flagged.data, { summary: null, reason: 'PRIVACY' });
    const short = await summary('fan');
    assert.equal(short.data.reason, 'TOO_SHORT');
    assert.equal(classifier.summaries, before + 1, 'only the one allowed text was sent');

    // A submitted ticket keeps the summary for the department, written after it is saved.
    const saved = async (description) => {
      const created = await api.call('POST', '/tickets', {
        token: tokens.EMP1,
        body: { description },
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.equal(created.data.summary, null, 'submitting does not wait for it');
      let detail;
      for (let i = 0; i < 40; i += 1) {
        detail = (await api.call('GET', `/tickets/${created.data._id}`, { token: tokens.EMP1 }))
          .data;
        if (detail.summary) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return detail.summary;
    };
    assert.match(await saved('மின்விசிறி ஓடவில்லை, வார்டு 3'), /^Summary of \d+ characters\.$/);
    assert.equal(await saved('Too warm in the room of patient Mrs. Lakshmi'), null);
    assert.equal(
      (await api.call('POST', '/tickets/summary', { body: { text: 'x'.repeat(20) } })).status,
      401,
    );
  },
);
