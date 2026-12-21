import express from 'express';
import { attemptLogin, changePassword } from '../accounts.js';
import { diffFields, recordAudit } from '../audit.js';
import { readMfaChallenge, signMfaChallenge, signSession } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { maskPhone, normalizeEmail, normalizeMobile } from '../masters/contact.js';
import {
  beginMfaSetup,
  disableMfa,
  enableMfa,
  mfaEnabled,
  mfaRequiredFor,
  verifyMfaSignIn,
} from '../mfa.js';
import { OPEN_TICKET_STATUSES, Ticket } from '../models.js';
import { workAccess } from '../tickets/access.js';

function readCredential(value, maxLength) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value);
  return text.length > maxLength ? '' : text;
}

const timeOfDay = (date) =>
  date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

/** What the client may know about the signed-in employee: read-only identity context. */
export async function publicUser(
  employee,
  { accounts, sessionMfa = false, passwordChange = false } = {},
) {
  await employee.populate('department', 'name');
  return {
    id: employee.id,
    employeeId: employee.employeeId,
    name: employee.name,
    role: employee.role,
    department: employee.department?.name ?? null,
    designation: employee.designation ?? null,
    // Signed in with the default password: the client shows only "choose your password".
    passwordChangeRequired: passwordChange,
    // No WhatsApp number they entered or confirmed: the client asks for it after sign-in.
    contactNeeded: !(employee.phone && employee.phoneVerified) && !employee.whatsappOptOut,
    // Tickets they picked up and are still open (they keep the queue even after moving department).
    assignedOpen: await Ticket.countDocuments({
      assignee: employee._id,
      status: { $in: OPEN_TICKET_STATUSES },
    }),
    // On the staff of a service department: sees its tickets in the work queue.
    departmentStaff: (await workAccess(employee)).members.size > 0,
    mfa: {
      enabled: mfaEnabled(employee),
      required: accounts ? mfaRequiredFor(employee, accounts) : false,
      // The client shows only the setup screen until this sign-in has passed the second step.
      setupNeeded: accounts ? mfaRequiredFor(employee, accounts) && !sessionMfa : false,
    },
  };
}

const profile = (employee) => ({
  phone: maskPhone(employee.phone),
  phoneVerified: Boolean(employee.phoneVerified),
  email: employee.email ?? null,
  designation: employee.designation ?? null,
});

/**
 * Checks { phone?, confirmPhone?, email?, designation? }: only what is sent changes. confirmPhone
 * says the number on record is their WhatsApp number.
 */
function profileUpdates(employee, body) {
  if (typeof body !== 'object' || body === null) throw new HttpError(400, 'Details are not valid');
  const updates = {};
  if (body.phone !== undefined) {
    const phone = normalizeMobile(body.phone);
    if (!phone.value) throw new HttpError(400, 'Enter a 10-digit Indian mobile number');
    Object.assign(updates, {
      phone: phone.value,
      phoneVerified: true,
      phoneVerifiedBy: 'SELF',
    });
    if (phone.value !== employee.phone) updates.phoneSource = 'SELF';
  } else if (body.confirmPhone === true && employee.phone && !employee.phoneVerified)
    Object.assign(updates, { phoneVerified: true, phoneVerifiedBy: 'SELF' });
  if (body.email !== undefined) {
    const email = normalizeEmail(body.email);
    if (email.invalid) throw new HttpError(400, 'Email is not valid');
    updates.email = email.value;
  }
  if (body.designation !== undefined) {
    if (typeof body.designation !== 'string' || body.designation.length > 200)
      throw new HttpError(400, 'Designation must be text of at most 200 characters');
    updates.designation = body.designation.trim() || null;
  }
  return updates;
}

async function saveProfile(employee, updates) {
  const changes = diffFields(employee.toObject(), updates, Object.keys(updates));
  if (Object.keys(changes).length) {
    employee.set(updates);
    await employee.save();
    await recordAudit({
      actor: employee._id,
      action: 'PROFILE_UPDATED',
      entity: 'Employee',
      entityId: employee._id,
      changes,
    });
  }
}

export function identityRoutes({ config, requireAuth, loginLimiters }) {
  const router = express.Router();
  const accounts = config.accounts;
  const session = async (employee, { mfa = false, passwordChange = false } = {}) => ({
    token: signSession(employee, config, { mfa, passwordChange }),
    user: await publicUser(employee, { accounts, sessionMfa: mfa, passwordChange }),
  });
  // After the password: a session, or the authenticator step first. A sign-in with the default
  // password carries that through the second step, so it still has to choose a password.
  const afterPassword = async (employee, { passwordChange = false } = {}) =>
    mfaEnabled(employee)
      ? {
          mfaRequired: true,
          mfaToken: signMfaChallenge(employee, config.jwtSecret, { passwordChange }),
        }
      : session(employee, { passwordChange });
  const lockedResponse = (res, locked, what) =>
    res.status(423).json({
      error: `Too many wrong ${what}. The account is locked until ${timeOfDay(locked)}; an admin can unlock it sooner.`,
      lockedUntil: locked,
    });

  router.post(
    '/auth/login',
    ...loginLimiters,
    wrap(async (req, res) => {
      const employeeId = readCredential(req.body?.employeeId, 64).trim();
      const password = readCredential(req.body?.password, 200);
      if (!employeeId || !password)
        return res.status(400).json({ error: 'Employee ID and password are required' });
      const { employee, locked, passwordChange } = await attemptLogin({
        employeeId,
        password,
        accounts: config.accounts,
      });
      if (locked) return lockedResponse(res, locked, 'passwords');
      if (!employee) return res.status(401).json({ error: 'Invalid credentials' });
      res.json(await afterPassword(employee, { passwordChange }));
    }),
  );

  // Second step: the code from the authenticator app, with the token from the password step.
  router.post(
    '/auth/mfa',
    ...loginLimiters,
    wrap(async (req, res) => {
      const challenge = readMfaChallenge(
        readCredential(req.body?.mfaToken, 2000),
        config.jwtSecret,
      );
      if (!challenge)
        return res
          .status(401)
          .json({ error: 'The sign-in has expired; enter your password again' });
      const { employee, locked } = await verifyMfaSignIn({
        employeeId: challenge.sub,
        code: readCredential(req.body?.code, 16),
        accounts,
      });
      if (locked) return lockedResponse(res, locked, 'codes');
      if (!employee || employee.sessionVersion !== challenge.sv)
        return res.status(401).json({ error: 'The code is not correct or has already been used' });
      res.json(await session(employee, { mfa: true, passwordChange: challenge.pc === true }));
    }),
  );

  // Ends every other session of the account and returns a fresh token for this one. After a
  // sign-in with the default password this is the only thing the session may do.
  router.post(
    '/auth/change-password',
    requireAuth.password,
    wrap(async (req, res) => {
      // The first sign-in sends the employee's details with the password.
      const updates = profileUpdates(req.employee, req.body?.details ?? {});
      const employee = await changePassword({
        employee: req.employee,
        currentPassword: readCredential(req.body?.currentPassword, 200),
        newPassword: readCredential(req.body?.newPassword, 200),
        accounts,
      });
      await saveProfile(employee, updates);
      res.json(await session(employee, { mfa: req.sessionMfa }));
    }),
  );

  router.get(
    '/me',
    requireAuth.password,
    wrap(async (req, res) =>
      res.json(
        await publicUser(req.employee, {
          accounts,
          sessionMfa: req.sessionMfa,
          passwordChange: req.passwordChange,
        }),
      ),
    ),
  );

  // The details employees keep up to date themselves. Name and home department are HR's: the
  // department decides whose tickets they see. The number is shown masked (shared computers).
  // Readable before they have chosen a password, so the first screen can show HR's details.
  router.get(
    '/me/profile',
    requireAuth.password,
    wrap(async (req, res) => res.json(profile(req.employee))),
  );

  router.patch(
    '/me/profile',
    requireAuth,
    wrap(async (req, res) => {
      const { employee, body = {} } = req;
      await saveProfile(employee, profileUpdates(employee, body));
      res.json(profile(employee));
    }),
  );

  // Two-step sign-in: start setup (the key and the link for a QR code), then confirm with a code.
  router.post(
    '/auth/mfa/setup',
    requireAuth.setup,
    wrap(async (req, res) => res.json(await beginMfaSetup(req.employee))),
  );
  router.post(
    '/auth/mfa/enable',
    requireAuth.setup,
    wrap(async (req, res) => {
      const employee = await enableMfa(req.employee, readCredential(req.body?.code, 16));
      // Every other session ended; this one continues with the second step passed.
      res.json(await session(employee, { mfa: true }));
    }),
  );
  router.post(
    '/auth/mfa/disable',
    requireAuth,
    wrap(async (req, res) => {
      const employee = await disableMfa({
        employee: req.employee,
        password: readCredential(req.body?.password, 200),
        code: readCredential(req.body?.code, 16),
        accounts,
      });
      if (!employee) throw new HttpError(404, 'Account not found');
      res.json(await session(employee));
    }),
  );

  return router;
}
