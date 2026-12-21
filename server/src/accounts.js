// Sign-in, lockout, the default first password and password changes. Every path that sets a
// password goes through setPassword, which also ends the account's existing sessions.
//
// An account without a password of its own (new, imported from HR, or reset by an admin) signs in
// with the shared default password (DEFAULT_PASSWORD). That session may only choose a password:
// the API refuses everything else with PASSWORD_CHANGE_REQUIRED until it has (auth.js).
import crypto from 'node:crypto';
import { recordAudit } from './audit.js';
import { HttpError } from './http.js';
import { Employee } from './models.js';
import {
  hashPassword,
  isAcceptablePassword,
  MIN_PASSWORD_LENGTH,
  needsRehash,
  verifyPassword,
} from './passwords.js';

let dummyHash;
/** Spends the same time as a real password check, so unknown IDs are not revealed by timing. */
async function burnPasswordCheck(password) {
  dummyHash ??= hashPassword(crypto.randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummyHash);
}

/** Compares in constant time, so the default password is not revealed by timing. */
function sameText(a, b) {
  const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/** True when the typed password is the configured default (never when none is configured). */
export const isDefaultPassword = (password, accounts) =>
  Boolean(accounts?.defaultPassword) && sameText(password, accounts.defaultPassword);

/** Throws a 400 with the reason when a new password is not acceptable. */
export function checkNewPassword(password, employee, accounts) {
  if (!isAcceptablePassword(password) || password.length > 200)
    throw new HttpError(400, `Use a password of ${MIN_PASSWORD_LENGTH} to 200 characters`);
  if (isDefaultPassword(password, accounts))
    throw new HttpError(400, 'Choose your own password, not the default one');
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
 * Checks a sign-in attempt and applies the lockout policy. `passwordChange` is set when the
 * account has no password of its own and the default one was used.
 * @returns {Promise<{ employee?: object, locked?: Date, passwordChange?: boolean }>}
 */
export async function attemptLogin({ employeeId, password, accounts }) {
  const employee = await Employee.findOne({ employeeId, active: true }).select('+passwordHash');
  if (!employee) {
    await burnPasswordCheck(password);
    return {};
  }
  if (employee.lockedUntil > new Date()) return { locked: employee.lockedUntil };

  if (!employee.passwordHash) {
    // Same time as a real check, so accounts still on the default are not revealed by timing.
    await burnPasswordCheck(password);
    if (isDefaultPassword(password, accounts)) {
      if ((employee.failedLogins || employee.lockedUntil) && !employee.mfa?.enabledAt)
        await Employee.updateOne(
          { _id: employee._id },
          { $set: { failedLogins: 0 }, $unset: { lockedUntil: 1 } },
        );
      return { employee, passwordChange: true };
    }
    return recordFailedSignIn(employee, accounts);
  }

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
 * The employee's own change. A session that signed in with the default password (the account has
 * no password of its own) sets the first one without typing the default again.
 */
export async function changePassword({ employee, currentPassword, newPassword, accounts }) {
  const current = await Employee.findById(employee._id).select('+passwordHash');
  if (!current) throw new HttpError(404, 'Account not found');
  const first = !current.passwordHash;
  if (!first && !(await verifyPassword(currentPassword, current.passwordHash)))
    throw new HttpError(400, 'The current password is not correct');
  checkNewPassword(newPassword, current, accounts);
  if (!first && currentPassword === newPassword)
    throw new HttpError(400, 'Choose a password different from the current one');
  const updated = await setPassword(
    current._id,
    newPassword,
    first && !current.activatedAt ? { activatedAt: new Date() } : {},
  );
  await recordAudit({
    actor: current._id,
    action: first ? 'DEFAULT_PASSWORD_REPLACED' : 'PASSWORD_CHANGED',
    entity: 'Employee',
    entityId: current._id,
  });
  return updated;
}

/**
 * An admin sends an account back to the default password (forgotten password): its own password
 * is removed, every session ends, and the next sign-in must choose a new one.
 */
export async function resetToDefaultPassword({ employee, actor, reason, accounts }) {
  if (!accounts.defaultPassword)
    throw new HttpError(409, 'No default password is configured on the server (DEFAULT_PASSWORD)');
  if (!employee.active) throw new HttpError(409, 'Reactivate the employee first');
  if (String(employee._id) === String(actor))
    throw new HttpError(400, 'Change your own password on the My account page');
  await Employee.updateOne(
    { _id: employee._id },
    {
      $set: { failedLogins: 0 },
      $unset: { passwordHash: 1, lockedUntil: 1 },
      $inc: { sessionVersion: 1 },
    },
  );
  await recordAudit({
    actor,
    action: 'PASSWORD_RESET_TO_DEFAULT',
    entity: 'Employee',
    entityId: employee._id,
    reason,
  });
}
