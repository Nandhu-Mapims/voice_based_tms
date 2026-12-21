import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base32Decode,
  base32Encode,
  codeForStep,
  generateSecret,
  matchCode,
  otpauthUri,
  stepAt,
} from '../src/totp.js';

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890" (the last 6 of the 8-digit values).
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('codes match the RFC 6238 test vectors', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [seconds, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])
    assert.equal(codeForStep(RFC_SECRET, stepAt(seconds * 1000)), code, `T=${seconds}`);
});

test('base32 round-trips and new secrets are 160 bits', () => {
  const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
  assert.equal(base32Decode(generateSecret()).length, 20);
  assert.throws(() => base32Decode('not-base32!'), /base32/);
});

test('a code is accepted one step either side, and never twice', () => {
  const secret = generateSecret();
  const time = Date.UTC(2026, 11, 4, 6, 30, 10);
  const now = stepAt(time);
  assert.equal(matchCode(secret, codeForStep(secret, now), { time }), now);
  assert.equal(matchCode(secret, codeForStep(secret, now - 1), { time }), now - 1);
  assert.equal(matchCode(secret, codeForStep(secret, now + 1), { time }), now + 1);
  assert.equal(matchCode(secret, codeForStep(secret, now - 2), { time }), null);
  // Already used: the same step, or anything older.
  assert.equal(matchCode(secret, codeForStep(secret, now), { time, lastStep: now }), null);
  assert.equal(matchCode(secret, codeForStep(secret, now - 1), { time, lastStep: now }), null);
  // Typed with a space; not six digits.
  const code = codeForStep(secret, now);
  assert.equal(matchCode(secret, `${code.slice(0, 3)} ${code.slice(3)}`, { time }), now);
  assert.equal(matchCode(secret, '12345', { time }), null);
  assert.equal(matchCode(secret, undefined, { time }), null);
});

test('the setup link carries the issuer and account', () => {
  const uri = otpauthUri({ issuer: 'MAPIMS Helpdesk', account: 'E100', secret: 'ABCD' });
  assert.match(uri, /^otpauth:\/\/totp\/MAPIMS%20Helpdesk%3AE100\?secret=ABCD&issuer=MAPIMS/);
});
