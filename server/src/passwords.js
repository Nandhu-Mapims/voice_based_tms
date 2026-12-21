// Password hashing with scrypt from Node's crypto, which runs in libuv's thread pool: a morning
// rush of sign-ins does not stall other requests (the Phase 9 load test found that pure-JS
// bcrypt did). Parameters follow OWASP's scrypt guidance (N=2^15, r=8, p=3: 32 MiB, ~0.4 s).
// Hashes from before (bcrypt, "$2…") still verify and are replaced at the next sign-in.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';

const scrypt = promisify(crypto.scrypt);

// Six at the hospital's request (December 2026); the lockout is what slows guessing.
export const MIN_PASSWORD_LENGTH = 6;
// The first admin, created on the server.
export const MIN_BOOTSTRAP_PASSWORD_LENGTH = 12;
const LOG_N = 15;
const R = 8;
const P = 3;
const KEY_BYTES = 32;
const PREFIX = `scrypt$${LOG_N}$${R}$${P}$`;
const options = (logN, r, p) => ({ N: 2 ** logN, r, p, maxmem: 256 * 2 ** logN * r + 1024 * 1024 });

export function isAcceptablePassword(password, minLength = MIN_PASSWORD_LENGTH) {
  return typeof password === 'string' && password.length >= minLength;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_BYTES, options(LOG_N, R, P));
  return `${PREFIX}${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (stored.startsWith('$2')) return bcrypt.compare(password, stored);
  const [scheme, logN, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(
    password,
    Buffer.from(salt, 'base64'),
    expected.length,
    options(Number(logN), Number(r), Number(p)),
  );
  return crypto.timingSafeEqual(actual, expected);
}

/** True for hashes made with older settings or bcrypt; replace them after a good sign-in. */
export const needsRehash = (stored) => typeof stored === 'string' && !stored.startsWith(PREFIX);
