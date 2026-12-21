import test from 'node:test';
import assert from 'node:assert/strict';
import { privacyFlags } from '../src/privacy.js';

test('patient record numbers and names are spotted', () => {
  for (const text of [
    'UHID 20231234 bed 4 call bell not working',
    'MRN: A12345 printout failed',
    'IP no. 2024/5678 discharge summary will not print',
    'patient id 778812 wristband printer jammed',
  ])
    assert.deepEqual(privacyFlags(text), ['RECORD_NUMBER'], text);
  for (const text of [
    'Patient name Lakshmi, the bed motor is stuck',
    'pt: Mrs. Devi room AC not cooling',
    'நோயாளியின் பெயர் ராணி, படுக்கை உடைந்துள்ளது',
  ])
    assert.deepEqual(privacyFlags(text), ['PATIENT_NAME'], text);
});

test('ordinary facility issues are not flagged', () => {
  for (const text of [
    'Ward 3 printer not working since morning',
    'The patient lift in block B is stuck on floor 2',
    'AC in OT 4 is leaking water, asset tag 120034',
    'Bed 12 call bell broken; patients are waiting',
    'Need a new IP phone at the nurses station',
    'emergency lab printer shows paper jam',
  ])
    assert.deepEqual(privacyFlags(text), [], text);
});
