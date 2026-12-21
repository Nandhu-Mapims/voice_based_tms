// Time-based one-time passwords (RFC 6238 over RFC 4226 HOTP): SHA-1, 6 digits, 30-second steps,
// the defaults every authenticator app supports. Pure functions; the caller stores the last used
// step so a code cannot be replayed.
import crypto from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
const DIGITS = 6;
// Codes from one step before or after are accepted for clock drift on phones.
const DRIFT_STEPS = 1;
const SECRET_BYTES = 20;

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text) {
  const clean = String(text)
    .toUpperCase()
    .replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 text');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export const generateSecret = () => base32Encode(crypto.randomBytes(SECRET_BYTES));

export const stepAt = (time = Date.now()) => Math.floor(time / 1000 / STEP_SECONDS);

/** The code for one time step. */
export function codeForStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Checks a typed code. Returns the matching step, or null. A step at or below `lastStep` is
 * refused, so a code that has been used (or an older one) cannot be used again.
 */
export function matchCode(secret, typed, { lastStep = -1, time = Date.now() } = {}) {
  const code = String(typed ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  const now = stepAt(time);
  let found = null;
  // Check every candidate so the time taken does not depend on which one matched.
  for (let step = now - DRIFT_STEPS; step <= now + DRIFT_STEPS; step++) {
    const expected = Buffer.from(codeForStep(secret, step));
    if (crypto.timingSafeEqual(expected, Buffer.from(code)) && step > lastStep) found ??= step;
  }
  return found;
}

/** The otpauth:// link authenticator apps read from a QR code. */
export function otpauthUri({ issuer, account, secret }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params}`;
}
