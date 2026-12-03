import express from 'express';
import { Employee } from '../models.js';
import { signSession } from '../auth.js';
import { verifyPassword } from '../passwords.js';
import { wrap } from '../http.js';

function readCredential(value, maxLength) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value);
  return text.length > maxLength ? '' : text;
}

export function identityRoutes({ config, requireAuth, loginLimiters }) {
  const router = express.Router();

  router.post(
    '/auth/login',
    ...loginLimiters,
    wrap(async (req, res) => {
      const employeeId = readCredential(req.body?.employeeId, 64).trim();
      const password = readCredential(req.body?.password, 200);
      if (!employeeId || !password)
        return res.status(400).json({ error: 'Employee ID and password are required' });
      const employee = await Employee.findOne({ employeeId, active: true }).select('+passwordHash');
      // Accounts without a password have not been activated yet and cannot sign in.
      if (!employee?.passwordHash || !(await verifyPassword(password, employee.passwordHash)))
        return res.status(401).json({ error: 'Invalid credentials' });
      res.json({
        token: signSession(employee, config.jwtSecret),
        user: {
          id: employee.id,
          name: employee.name,
          role: employee.role,
          employeeId: employee.employeeId,
        },
      });
    }),
  );

  router.get('/me', requireAuth, (req, res) =>
    res.json({
      id: req.employee.id,
      name: req.employee.name,
      role: req.employee.role,
      employeeId: req.employee.employeeId,
    }),
  );

  return router;
}
