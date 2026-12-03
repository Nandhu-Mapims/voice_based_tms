import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestRoute } from '../src/routing.js';

const department = { _id: 'it', active: true, hod: 'hod-it' };
const categories = [
  { _id: 'printer', keywords: ['printer', 'printing'], department },
  {
    _id: 'power',
    keywords: ['power', 'electricity'],
    department: { _id: 'maintenance', active: true, hod: 'hod-maintenance' },
  },
];
test('routes a clear issue to the category department HoD', () => {
  assert.equal(suggestRoute('The lab printer has stopped working', categories).hod, 'hod-it');
});
test('sends ambiguous or unmatched issues for triage', () => {
  assert.equal(suggestRoute('printer and power fault', categories), null);
  assert.equal(suggestRoute('need assistance', categories), null);
});
test('never auto-routes without an active department HoD', () => {
  assert.equal(
    suggestRoute('printer fault', [{ ...categories[0], department: { active: true } }]),
    null,
  );
});
