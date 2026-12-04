import express from 'express';
import { attemptLogin, changePassword, redeemAccessCode } from '../accounts.js';
import { readMfaChallenge, signMfaChallenge, signSession } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import {
  beginMfaSetup,
  disableMfa,
  enableMfa,
  mfaEnabled,
  mfaRequiredFor,
  verifyMfaSignIn,
} from '../mfa.js';
import { OPEN_TICKET_STATUSES, Ticket } from '../models.js';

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
export async function publicUser(employee, { accounts, sessionMfa = false } = {}) {
  await employee.populate('department', 'name');
  return {
    id: employee.id,
    employeeId: employee.employeeId,
    name: employee.name,
    role: employee.role,
    department: employee.department?.name ?? null,
    designation: employee.designation ?? null,
    // Staff who are not HoDs still need the work queue when tickets are delegated to them.
    assignedOpen: await Ticket.countDocuments({
      assignee: employee._id,
      status: { $in: OPEN_TICKET_STATUSES },
    }),
    mfa: {
      enabled: mfaEnabled(employee),
      required: accounts ? mfaRequiredFor(employee, accounts) : false,
      // The client shows only the setup screen until this sign-in has passed the second step.
      setupNeeded: accounts ? mfaRequiredFor(employee, accounts) && !sessionMfa : false,
    },
  };
}

export function identityRoutes({ config, requireAuth, loginLimiters }) {
  const router = express.Router();
  const accounts = config.accounts;
  const session = async (employee, { mfa = false } = {}) => ({
    token: signSession(employee, config, { mfa }),
    user: await publicUser(employee, { accounts, sessionMfa: mfa }),
  });
  // After the password (or an activation code): a session, or the authenticator step first.
  const afterPassword = async (employee) =>
    mfaEnabled(employee)
      ? { mfaRequired: true, mfaToken: signMfaChallenge(employee, config.jwtSecret) }
      : session(employee);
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
      const { employee, locked } = await attemptLogin({
        employeeId,
        password,
        accounts: config.accounts,
      });
      if (locked) return lockedResponse(res, locked, 'passwords');
      if (!employee) return res.status(401).json({ error: 'Invalid credentials' });
      res.json(await afterPassword(employee));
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
      res.json(await session(employee, { mfa: true }));
    }),
  );

  // First sign-in and forgotten passwords: the employee sets a password with an admin-issued code.
  router.post(
    '/auth/activate',
    ...loginLimiters,
    wrap(async (req, res) => {
      const employeeId = readCredential(req.body?.employeeId, 64).trim();
      const code = readCredential(req.body?.code, 32);
      const newPassword = readCredential(req.body?.newPassword, 200);
      if (!employeeId || !code || !newPassword)
        return res.status(400).json({ error: 'Employee ID, code and new password are required' });
      const employee = await redeemAccessCode({ employeeId, code, newPassword });
      res.json(await afterPassword(employee));
    }),
  );

  // Ends every other session of the account and returns a fresh token for this one.
  router.post(
    '/auth/change-password',
    requireAuth.setup,
    wrap(async (req, res) => {
      const employee = await changePassword({
        employee: req.employee,
        currentPassword: readCredential(req.body?.currentPassword, 200),
        newPassword: readCredential(req.body?.newPassword, 200),
      });
      res.json(await session(employee, { mfa: req.sessionMfa }));
    }),
  );

  router.get(
    '/me',
    requireAuth.setup,
    wrap(async (req, res) =>
      res.json(await publicUser(req.employee, { accounts, sessionMfa: req.sessionMfa })),
    ),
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
