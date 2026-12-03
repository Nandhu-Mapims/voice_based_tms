import express from 'express';
import { attemptLogin, changePassword, redeemAccessCode } from '../accounts.js';
import { signSession } from '../auth.js';
import { wrap } from '../http.js';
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
export async function publicUser(employee) {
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
  };
}

export function identityRoutes({ config, requireAuth, loginLimiters }) {
  const router = express.Router();
  const session = async (employee) => ({
    token: signSession(employee, config.jwtSecret),
    user: await publicUser(employee),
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
      if (locked)
        return res.status(423).json({
          error: `Too many wrong passwords. The account is locked until ${timeOfDay(locked)}; an admin can unlock it sooner.`,
          lockedUntil: locked,
        });
      if (!employee) return res.status(401).json({ error: 'Invalid credentials' });
      res.json(await session(employee));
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
      res.json(await session(employee));
    }),
  );

  // Ends every other session of the account and returns a fresh token for this one.
  router.post(
    '/auth/change-password',
    requireAuth,
    wrap(async (req, res) => {
      const employee = await changePassword({
        employee: req.employee,
        currentPassword: readCredential(req.body?.currentPassword, 200),
        newPassword: readCredential(req.body?.newPassword, 200),
      });
      res.json(await session(employee));
    }),
  );

  router.get(
    '/me',
    requireAuth,
    wrap(async (req, res) => res.json(await publicUser(req.employee))),
  );

  return router;
}
