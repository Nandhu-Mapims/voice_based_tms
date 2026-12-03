import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerOf, suggestRoute } from '../src/routing.js';

const person = (id, active = true) => ({ _id: id, active });
const it = { _id: 'it', active: true, receivesTickets: true, hod: person('hod-it') };
const maintenance = {
  _id: 'maintenance',
  active: true,
  receivesTickets: true,
  hod: person('hod-maintenance'),
};
const categories = [
  { _id: 'printer', keywords: ['printer', 'printing'], department: it },
  { _id: 'power', keywords: ['power', 'electricity'], department: maintenance },
];

test('routes a clear issue to the category department HoD', () => {
  assert.equal(suggestRoute('The lab printer has stopped working', categories).hod, 'hod-it');
});

test('sends ambiguous or unmatched issues for triage', () => {
  assert.equal(suggestRoute('printer and power fault', categories), null);
  assert.equal(suggestRoute('need assistance', categories), null);
});

test('never auto-routes without an active owner', () => {
  const noHod = { ...it, hod: undefined };
  assert.equal(suggestRoute('printer fault', [{ ...categories[0], department: noHod }]), null);
});

test('ownerOf prefers an active primary, then an active backup, then nobody', () => {
  const department = { active: true, receivesTickets: true };
  assert.equal(ownerOf({ ...department, hod: person('p'), backupHod: person('b') }), 'p');
  assert.equal(ownerOf({ ...department, hod: person('p', false), backupHod: person('b') }), 'b');
  assert.equal(
    ownerOf({ ...department, hod: person('p', false), backupHod: person('b', false) }),
    null,
  );
  assert.equal(ownerOf({ ...department }), null);
});

test('ownerOf ignores inactive departments and departments that do not receive tickets', () => {
  assert.equal(ownerOf({ active: false, receivesTickets: true, hod: person('p') }), null);
  assert.equal(ownerOf({ active: true, receivesTickets: false, hod: person('p') }), null);
});

test('ownerOf does not trust an unpopulated reference', () => {
  assert.equal(ownerOf({ active: true, receivesTickets: true, hod: 'some-id' }), null);
});
