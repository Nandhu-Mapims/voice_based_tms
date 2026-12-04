// Sign-in, lockout, activation/reset codes and password changes. Every path that sets a password
// goes through setPassword, which also ends the account's existing sessions.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { recordAudit } from './audit.js';
import { HttpError } from './http.js';
import { ACCESS_CODE_MAX_ATTEMPTS, AccessCode, Employee } from './models.js';
import {
  hashPassword,
  isAcceptablePassword,
  MIN_PASSWORD_LENGTH,
  needsRehash,
  verifyPassword,
} from './passwords.js';

const scrypt = promisify(crypto.scrypt);

// No 0/O, 1/I/L: codes are read off paper and typed on phones.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
export const MAX_BATCH_CODES = 500;
const INVALID_CODE = 'The employee ID or code is not valid, or the code has expired';

let dummyHash;
/** Spends the same time as a real password check, so unknown IDs are not revealed by timing. */
async function burnPasswordCheck(password) {
  dummyHash ??= hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummyHash);
}

/** Shows a code as XXXX-XXXX. */
export const formatCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
/** Accepts a code typed with spaces, dashes or lower case. */
export const normalizeCode = (value) =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .slice(0, 32);

export function generateCode() {
  let code = '';
  for (const byte of crypto.randomBytes(CODE_LENGTH)) {
    // 248 is the largest multiple of the alphabet size below 256; skip bytes above it.
    if (byte >= 248) return generateCode();
    code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return code;
}

async function hashCode(code) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(code, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

async function codeMatches(code, stored) {
  const [, salt, hash] = stored.split('$');
  const expected = Buffer.from(hash, 'base64');
  const actual = await scrypt(code, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

/** Throws a 400 with the reason when a new password is not acceptable. */
export function checkNewPassword(password, employee) {
  if (!isAcceptablePassword(password) || password.length > 200)
    throw new HttpError(400, `Use a password of ${MIN_PASSWORD_LENGTH} to 200 characters`);
  const id = employee.employeeId.toLowerCase();
  if (id.length >= 3 && password.toLowerCase().includes(id))
    throw new HttpError(400, 'The password must not contain your employee ID');
}

/** Sets a new password, clears any lock and ends every existing session of the account. */
export async function setPassword(employeeId, password, extra = {}) {
  return Employee.findByIdAndUpdate(
    employeeId,
    {
      $set: { passwordHash: await hashPassword(password), failedLogins: 0, ...extra },
      $unset: { lockedUntil: 1 },
      $inc: { sessionVersion: 1 },
    },
    { new: true },
  );
}

/**
 * Checks a sign-in attempt and applies the lockout policy.
 * @returns {Promise<{ employee?: object, locked?: Date }>}
 */
export async function attemptLogin({ employeeId, password, accounts }) {
  const employee = await Employee.findOne({ employeeId, active: true }).select('+passwordHash');
  // Accounts without a password have not been activated yet and cannot sign in.
  if (!employee?.passwordHash) {
    await burnPasswordCheck(password);
    return {};
  }
  if (employee.lockedUntil > new Date()) return { locked: employee.lockedUntil };

  if (await verifyPassword(password, employee.passwordHash)) {
    // An older hash (bcrypt) is replaced now that the password is known; sessions are unaffected.
    if (needsRehash(employee.passwordHash))
      await Employee.updateOne(
        { _id: employee._id, passwordHash: employee.passwordHash },
        { $set: { passwordHash: await hashPassword(password) } },
      );
    // With two-step sign-in the count is cleared only after the code, so a known password cannot
    // be used to reset the count between guesses at the code.
    if ((employee.failedLogins || employee.lockedUntil) && !employee.mfa?.enabledAt)
      await Employee.updateOne(
        { _id: employee._id },
        { $set: { failedLogins: 0 }, $unset: { lockedUntil: 1 } },
      );
    return { employee };
  }

  return recordFailedSignIn(employee, accounts);
}

/**
 * Counts a wrong password or two-step code and locks the account at the threshold.
 * @returns {Promise<{ locked?: Date }>}
 */
export async function recordFailedSignIn(employee, accounts) {
  const updated = await Employee.findByIdAndUpdate(
    employee._id,
    { $inc: { failedLogins: 1 } },
    { new: true },
  );
  if (updated.failedLogins >= accounts.lockoutThreshold) {
    const lockedUntil = new Date(Date.now() + accounts.lockoutMinutes * 60_000);
    await Employee.updateOne({ _id: employee._id }, { $set: { failedLogins: 0, lockedUntil } });
    await recordAudit({
      action: 'ACCOUNT_LOCKED',
      entity: 'Employee',
      entityId: employee._id,
      reason: `${accounts.lockoutThreshold} wrong passwords or codes in a row`,
      changes: { lockedUntil: { from: null, to: lockedUntil } },
    });
    return { locked: lockedUntil };
  }
  return {};
}

export async function unlockAccount({ employee, actor, reason }) {
  await Employee.updateOne(
    { _id: employee._id },
    { $set: { failedLogins: 0 }, $unset: { lockedUntil: 1 } },
  );
  await recordAudit({
    actor,
    action: 'ACCOUNT_UNLOCKED',
    entity: 'Employee',
    entityId: employee._id,
    reason,
  });
}

/**
 * Issues a new one-time code for an active employee, replacing any earlier code. ACTIVATE when
 * the account has no password yet, otherwise RESET. The plain code is returned only here.
 */
export async function issueAccessCode({ employee, actor, ttlHours, reason }) {
  if (!employee.active) throw new HttpError(409, 'Reactivate the employee before issuing a code');
  const purpose = employee.passwordHash ? 'RESET' : 'ACTIVATE';
  const code = generateCode();
  const expiresAt = new Date(Date.now() + ttlHours * 3_600_000);
  await AccessCode.findOneAndUpdate(
    { employee: employee._id },
    {
      $set: { purpose, codeHash: await hashCode(code), expiresAt, attempts: 0, issuedBy: actor },
    },
    { upsert: true },
  );
  await recordAudit({
    actor,
    action: purpose === 'ACTIVATE' ? 'ACTIVATION_CODE_ISSUED' : 'RESET_CODE_ISSUED',
    entity: 'Employee',
    entityId: employee._id,
    reason,
    changes: { codeExpiresAt: { from: null, to: expiresAt } },
  });
  return { code: formatCode(code), purpose, expiresAt };
}

/**
 * Sets the password chosen by the employee if the code is right. Each wrong code uses one of its
 * attempts; the last one deletes it. Errors never say whether the ID or the code was wrong.
 */
export async function redeemAccessCode({ employeeId, code, newPassword }) {
  const employee = await Employee.findOne({ employeeId, active: true }).select('+passwordHash');
  if (!employee) throw new HttpError(400, INVALID_CODE);
  checkNewPassword(newPassword, employee);

  // Claim one attempt atomically, so parallel guesses cannot exceed the limit.
  const record = await AccessCode.findOneAndUpdate(
    {
      employee: employee._id,
      expiresAt: { $gt: new Date() },
      attempts: { $lt: ACCESS_CODE_MAX_ATTEMPTS },
    },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!record) throw new HttpError(400, INVALID_CODE);

  const typed = normalizeCode(code);
  if (typed.length !== CODE_LENGTH || !(await codeMatches(typed, record.codeHash))) {
    if (record.attempts >= ACCESS_CODE_MAX_ATTEMPTS)
      await AccessCode.deleteOne({ _id: record._id });
    throw new HttpError(400, INVALID_CODE);
  }
  // Only the request that deletes the code may use it.
  const { deletedCount } = await AccessCode.deleteOne({ _id: record._id });
  if (!deletedCount) throw new HttpError(400, INVALID_CODE);

  const activating = !employee.passwordHash;
  const updated = await setPassword(
    employee._id,
    newPassword,
    activating ? { activatedAt: new Date() } : {},
  );
  await recordAudit({
    actor: employee._id,
    action: activating ? 'ACCOUNT_ACTIVATED' : 'PASSWORD_RESET',
    entity: 'Employee',
    entityId: employee._id,
  });
  return updated;
}

export async function changePassword({ employee, currentPassword, newPassword }) {
  const current = await Employee.findById(employee._id).select('+passwordHash');
  if (!current?.passwordHash || !(await verifyPassword(currentPassword, current.passwordHash)))
    throw new HttpError(400, 'The current password is not correct');
  checkNewPassword(newPassword, current);
  if (currentPassword === newPassword)
    throw new HttpError(400, 'Choose a password different from the current one');
  const updated = await setPassword(current._id, newPassword);
  await recordAudit({
    actor: current._id,
    action: 'PASSWORD_CHANGED',
    entity: 'Employee',
    entityId: current._id,
  });
  return updated;
}
