// Two-step sign-in with an authenticator app. Admins must use it when ADMIN_MFA_REQUIRED is on
// (the production default); anyone else may turn it on. Turning it on or off, and an admin's
// reset of someone else's, end that account's sessions and are audited.
import { recordFailedSignIn } from './accounts.js';
import { recordAudit } from './audit.js';
import { HttpError } from './http.js';
import { Employee } from './models.js';
import { verifyPassword } from './passwords.js';
import { generateSecret, matchCode, otpauthUri } from './totp.js';

export const MFA_ISSUER = 'MAPIMS Helpdesk';

export const mfaEnabled = (employee) => Boolean(employee?.mfa?.enabledAt);

/** Admins need the second step when the setting is on. */
export const mfaRequiredFor = (employee, accounts) =>
  Boolean(accounts.adminMfaRequired) && employee.role === 'ADMIN';

/** Starts (or restarts) setup: a new secret that becomes active only once a code from it works. */
export async function beginMfaSetup(employee) {
  if (mfaEnabled(employee))
    throw new HttpError(409, 'Two-step sign-in is already on; turn it off first to change the app');
  const secret = generateSecret();
  await Employee.updateOne({ _id: employee._id }, { $set: { 'mfa.pendingSecret': secret } });
  return {
    secret,
    uri: otpauthUri({ issuer: MFA_ISSUER, account: employee.employeeId, secret }),
  };
}

/** Confirms setup with a code from the app. Returns the updated employee (sessions ended). */
export async function enableMfa(employee, code) {
  const current = await Employee.findById(employee._id).select('+mfa.pendingSecret');
  if (mfaEnabled(current)) throw new HttpError(409, 'Two-step sign-in is already on');
  const secret = current?.mfa?.pendingSecret;
  if (!secret) throw new HttpError(409, 'Start the setup again');
  const step = matchCode(secret, code);
  if (step == null)
    throw new HttpError(400, 'That code does not match. Check the phone clock and try again.');
  const enabledAt = new Date();
  const updated = await Employee.findByIdAndUpdate(
    employee._id,
    {
      $set: { 'mfa.secret': secret, 'mfa.enabledAt': enabledAt, 'mfa.lastStep': step },
      $unset: { 'mfa.pendingSecret': 1 },
      $inc: { sessionVersion: 1 },
    },
    { new: true },
  );
  await recordAudit({
    actor: employee._id,
    action: 'MFA_ENABLED',
    entity: 'Employee',
    entityId: employee._id,
    changes: { mfa: { from: 'off', to: 'on' } },
  });
  return updated;
}

/**
 * Checks the second step of a sign-in. A wrong code counts towards the lockout; a used code is
 * refused. Returns { employee } on success, or { locked } / {}.
 */
export async function verifyMfaSignIn({ employeeId, code, accounts }) {
  const employee = await Employee.findOne({ _id: employeeId, active: true }).select('+mfa.secret');
  if (!employee?.mfa?.secret || !mfaEnabled(employee)) return {};
  if (employee.lockedUntil > new Date()) return { locked: employee.lockedUntil };
  const step = matchCode(employee.mfa.secret, code, { lastStep: employee.mfa.lastStep ?? -1 });
  if (step != null) {
    // Conditional, so two requests with the same code cannot both succeed.
    const claimed = await Employee.updateOne(
      {
        _id: employee._id,
        $or: [{ 'mfa.lastStep': { $lt: step } }, { 'mfa.lastStep': { $exists: false } }],
      },
      { $set: { 'mfa.lastStep': step, failedLogins: 0 }, $unset: { lockedUntil: 1 } },
    );
    if (claimed.modifiedCount) return { employee };
  }
  return recordFailedSignIn(employee, accounts);
}

/** The employee turns it off with their password and a current code. Admins cannot when required. */
export async function disableMfa({ employee, password, code, accounts }) {
  if (mfaRequiredFor(employee, accounts))
    throw new HttpError(403, 'Admins must keep two-step sign-in on');
  const current = await Employee.findById(employee._id).select('+passwordHash +mfa.secret');
  if (!mfaEnabled(current)) throw new HttpError(409, 'Two-step sign-in is not on');
  const passwordOk = await verifyPassword(String(password ?? ''), current.passwordHash);
  const step = matchCode(current.mfa.secret, code, { lastStep: current.mfa.lastStep ?? -1 });
  if (!passwordOk || step == null) {
    await recordFailedSignIn(current, accounts);
    throw new HttpError(400, 'The password or code is not correct');
  }
  return clearMfa(employee._id, { actor: employee._id, action: 'MFA_DISABLED' });
}

/** Another admin resets an employee's two-step sign-in (lost phone). They set it up again. */
export async function resetMfa({ employee, actor, reason }) {
  if (String(employee._id) === String(actor))
    throw new HttpError(403, 'Another admin must reset your own two-step sign-in');
  if (!mfaEnabled(employee)) throw new HttpError(409, 'Two-step sign-in is not on');
  return clearMfa(employee._id, { actor, action: 'MFA_RESET', reason });
}

async function clearMfa(id, { actor, action, reason }) {
  const updated = await Employee.findByIdAndUpdate(
    id,
    { $unset: { mfa: 1 }, $inc: { sessionVersion: 1 } },
    { new: true },
  );
  await recordAudit({
    actor,
    action,
    entity: 'Employee',
    entityId: id,
    reason,
    changes: { mfa: { from: 'on', to: 'off' } },
  });
  return updated;
}
