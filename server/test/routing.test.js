import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRules, routeText, tokenize } from '../src/routing/engine.js';
import { cleanRoutingSettings, DEFAULT_ROUTING_SETTINGS } from '../src/routing/settings.js';

const department = (code, name, staffed = true) => ({ id: code, code, name, staffed });
const IT = department('IT', 'IT');
const HIS = department('HIS', 'HIS / LIS support');
const MAINT = department('MAINT', 'Maintenance');
const BIOMED = department('BIOMED', 'Biomedical engineering', false);
const HR = department('HR', 'Human resources');

const CATEGORIES = [
  {
    id: 'c1',
    code: 'IT-EQUIPMENT',
    name: 'IT equipment',
    department: IT,
    keywords: ['printer', 'printing', 'not printing', 'computer', 'monitor', 'keyboard', 'wifi'],
  },
  {
    id: 'c2',
    code: 'HIS-LIS',
    name: 'HIS and LIS software',
    department: HIS,
    keywords: ['lab report', 'lab results', 'his login', 'lis', 'lab'],
  },
  {
    id: 'c3',
    code: 'MAINT-ELECTRICAL',
    name: 'Electrical',
    department: MAINT,
    keywords: ['power', 'light', 'fan', 'socket'],
  },
  {
    id: 'c4',
    code: 'MAINT-AIRCON',
    name: 'Air conditioning',
    department: MAINT,
    keywords: ['ac', 'air conditioner', 'not cooling'],
  },
  {
    id: 'c5',
    code: 'BIOMED-EQUIPMENT',
    name: 'Medical equipment',
    department: BIOMED,
    keywords: ['patient monitor', 'ventilator', 'infusion pump'],
    priority: 'HIGH',
  },
  {
    id: 'c6',
    code: 'HR-PAYROLL',
    name: 'Payroll',
    department: HR,
    keywords: ['salary', 'payslip'],
    autoRoute: false,
  },
];

const rules = (settings = {}, categories = CATEGORIES) =>
  compileRules({ settings: cleanRoutingSettings(settings), categories });
const route = (text, options, compiled = rules()) => routeText(compiled, text, options);

test('the plan examples: a place word never decides, a phrase beats a single word', () => {
  const printer = route('printer in lab not working');
  assert.equal(printer.decision, 'AUTO');
  assert.equal(printer.suggestion.departmentCode, 'IT');
  assert.deepEqual(printer.location, ['lab']);

  const aircon = route('AC in ICU not cooling');
  assert.equal(aircon.decision, 'AUTO');
  assert.equal(aircon.suggestion.categoryCode, 'MAINT-AIRCON');
  assert.deepEqual(aircon.location, ['icu']);

  // "lab report" (HIS) and "not printing" (IT) weigh the same: a person decides.
  const report = route('lab report not printing');
  assert.equal(report.decision, 'TRIAGE');
  assert.equal(report.reason, 'AMBIGUOUS');
  assert.deepEqual(report.candidates.map((c) => c.departmentCode).sort(), ['HIS', 'IT']);

  const software = route('lab report not showing in the system');
  assert.equal(software.suggestion.departmentCode, 'HIS');
});

test('a single place word kept as a keyword is ignored and reported', () => {
  const compiled = rules();
  const his = compiled.categories.find((c) => c.code === 'HIS-LIS');
  assert.deepEqual(his.ignored, ['lab']);
  assert.equal(route('emergency lab printer', {}, compiled).suggestion.departmentCode, 'IT');
});

test('two problems for two departments go to triage', () => {
  const result = route('Printer is jammed and the AC is not cooling');
  assert.equal(result.reason, 'MULTIPLE_ISSUES');
  assert.equal(result.issues, 2);
  // Two problems for the same department are one owner's work.
  assert.equal(route('The fan and the light in ward 5 are not working').decision, 'AUTO');
  assert.equal(route('Printer jammed. Monitor flickering.').suggestion.departmentCode, 'IT');
});

test('urgency raises the priority but never picks the owner', () => {
  const unknown = route('Urgent, patient waiting, please send someone');
  assert.equal(unknown.decision, 'TRIAGE');
  assert.equal(unknown.reason, 'NO_MATCH');
  assert.equal(unknown.priority, 'URGENT');

  const urgent = route('printer not working, urgent');
  assert.equal(urgent.suggestion.departmentCode, 'IT');
  assert.equal(urgent.priority, 'URGENT');

  assert.equal(route('printer not working', { serviceStopped: 'YES' }).priority, 'HIGH');
  assert.equal(route('printer not working').priority, 'NORMAL');
});

test('Tamil and Tanglish variants are matched, with case endings', () => {
  const tamil = route('வார்டு 5ல் ஏசி வேலை செய்யவில்லை');
  assert.equal(tamil.suggestion?.categoryCode, 'MAINT-AIRCON');
  assert.deepEqual(tamil.location, ['வார்டு 5ல்']);
  assert.equal(route('ஏசியில் தண்ணீர் வருகிறது').suggestion?.departmentCode, 'MAINT');
  assert.equal(route('current illa in room 12').suggestion?.departmentCode, 'MAINT');
  assert.equal(route('the A/C is leaking').suggestion?.departmentCode, 'MAINT');
  assert.equal(route('both printers are offline').suggestion?.departmentCode, 'IT');
});

test('keywords match whole words, not parts of words', () => {
  // "fan" inside "fantastic", "ac" inside "account", "lis" inside "list".
  assert.equal(route('fantastic account list').reason, 'NO_MATCH');
});

test('a manual category, a department without staff and weak scores go to triage with a suggestion', () => {
  const payroll = route('My salary slip is wrong, payslip missing');
  assert.equal(payroll.reason, 'MANUAL_CATEGORY');
  assert.equal(payroll.suggestion.departmentCode, 'HR');

  const biomed = route('ventilator alarm keeps beeping');
  assert.equal(biomed.reason, 'NO_OWNER');
  assert.equal(biomed.suggestion.departmentCode, 'BIOMED');
  assert.equal(biomed.priority, 'HIGH', 'the category priority applies');

  // A longer phrase claims its words: "patient monitor" is biomedical, not an IT monitor.
  assert.equal(route('patient monitor screen blank').suggestion.departmentCode, 'BIOMED');

  const strict = rules({ minScore: 2 });
  assert.equal(route('printer broken', {}, strict).reason, 'LOW_SCORE');
  assert.equal(route('printer not printing', {}, strict).decision, 'AUTO');

  const wide = rules({ minLead: 2 });
  assert.equal(route('printer and keyboard, fan', {}, wide).reason, 'MULTIPLE_ISSUES');
  assert.equal(route('printer keyboard fan', {}, wide).reason, 'AMBIGUOUS');
  assert.equal(route('printer keyboard monitor fan', {}, wide).decision, 'AUTO');
});

test('a repeated word counts once', () => {
  const result = route('printer printer printer light');
  assert.equal(result.reason, 'AMBIGUOUS');
});

test('tokenize splits clauses at punctuation and joining words', () => {
  const tokens = tokenize('A/C broken, and the fan; also light');
  assert.deepEqual(
    tokens.map((t) => `${t.word}@${t.clause}`),
    ['ac@0', 'broken@0', 'the@1', 'fan@1', 'light@2'],
  );
});

test('settings are validated and keep the defaults for missing fields', () => {
  const settings = cleanRoutingSettings({ mode: 'AUTO', minLead: 2 });
  assert.equal(settings.mode, 'AUTO');
  assert.equal(settings.minLead, 2);
  assert.deepEqual(settings.urgentTerms, DEFAULT_ROUTING_SETTINGS.urgentTerms);
  assert.throws(() => cleanRoutingSettings({ mode: 'MAGIC' }), /Unknown routing mode/);
  assert.throws(() => cleanRoutingSettings({ minScore: 0 }), /whole number/);
  assert.throws(() => cleanRoutingSettings({ minLead: 1.5 }), /whole number/);
  assert.throws(
    () =>
      cleanRoutingSettings({
        variants: [
          { from: 'x', to: 'y' },
          { from: 'X', to: 'z' },
        ],
      }),
    /more than once/,
  );
  assert.deepEqual(cleanRoutingSettings({ urgentTerms: [' asap ', 'ASAP', ''] }).urgentTerms, [
    'asap',
  ]);
});

test('emergency words mark the report urgent but never pick the department', () => {
  const fire = route('Smoke is coming from the switch board near the store');
  assert.deepEqual(fire.emergency, ['smoke']);
  assert.equal(fire.priority, 'URGENT');
  assert.ok(fire.priorityReasons.includes('Emergency words: smoke'));

  const oxygen = route('ICU bed 6 ஆக்சிஜன் வரல, please come');
  assert.deepEqual(oxygen.emergency, ['ஆக்சிஜன் வரல']);
  assert.equal(oxygen.reason, 'NO_MATCH', 'the emergency words do not route it');

  assert.deepEqual(route('printer not working').emergency, []);
  // Only phrases for Tamil: "புகை" alone would also match "புகைப்படம்" (photograph).
  assert.deepEqual(route('புகைப்படம் பிரிண்ட் ஆகல').emergency, []);
  assert.deepEqual(cleanRoutingSettings({ emergencyTerms: [' Fire ', 'fire'] }).emergencyTerms, [
    'Fire',
  ]);
});

test('a longer keyword claims an emergency word: a fire extinguisher fault is not a fire', () => {
  const SAFETY = department('SAFETY', 'Fire and Safety');
  const compiled = rules({}, [
    ...CATEGORIES,
    {
      id: 'c7',
      code: 'SAFETY-FIRE',
      name: 'Fire safety',
      department: SAFETY,
      keywords: ['fire', 'fire extinguisher', 'fire exit'],
    },
  ]);
  const empty = route('the fire extinguisher near the lift is empty', {}, compiled);
  assert.equal(empty.suggestion.departmentCode, 'SAFETY');
  assert.deepEqual(empty.emergency, []);
  assert.deepEqual(route('boxes block the fire exit', {}, compiled).emergency, []);
  // A fire that happened is still one, even when the extinguisher is mentioned too.
  const both = route('there was a fire and the fire extinguisher was empty', {}, compiled);
  assert.deepEqual(both.emergency, ['fire']);
  assert.equal(both.suggestion.departmentCode, 'SAFETY');
  // Tamil spoken English: ஃபயர் is read as fire.
  const tamil = route('ஃபயர் எக்ஸ்டிங்விஷர் காலியா இருக்கு', {}, compiled);
  assert.equal(tamil.suggestion.departmentCode, 'SAFETY');
  assert.deepEqual(tamil.emergency, []);
});
