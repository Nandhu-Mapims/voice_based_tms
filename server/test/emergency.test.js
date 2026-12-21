import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEmergencySettings } from '../src/routing/emergency.js';

test('emergency numbers are checked before they reach the intake form', () => {
  assert.deepEqual(
    cleanEmergencySettings({
      message: '  Stay with the patient.  ',
      contacts: [{ label: ' Fire ', phone: ' 2222 ' }],
    }),
    { message: 'Stay with the patient.', contacts: [{ label: 'Fire', phone: '2222' }] },
  );
  assert.deepEqual(cleanEmergencySettings({ contacts: [] }), { message: '', contacts: [] });
  assert.throws(
    () => cleanEmergencySettings({ contacts: [{ label: 'Fire', phone: 'call me' }] }),
    /digits/,
  );
  assert.throws(() => cleanEmergencySettings({ contacts: [{ label: '', phone: '2222' }] }), /name/);
  assert.throws(
    () => cleanEmergencySettings({ contacts: Array(7).fill({ label: 'A', phone: '12' }) }),
    /At most 6/,
  );
  assert.throws(() => cleanEmergencySettings({ message: 'x'.repeat(301), contacts: [] }), /300/);
});
