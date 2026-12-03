import jwt from 'jsonwebtoken';
import { Employee } from './models.js';

const ALGORITHM = 'HS256';
const SESSION_LIFETIME = '8h';

export function signSession(employee, jwtSecret) {
  return jwt.sign({ sub: String(employee.id), sv: employee.sessionVersion ?? 0 }, jwtSecret, {
    algorithm: ALGORITHM,
    expiresIn: SESSION_LIFETIME,
  });
}

export function requireAuth(jwtSecret) {
  return async (req, res, next) => {
    try {
      const token = /^Bearer (.+)$/i.exec(req.get('authorization') || '')?.[1];
      if (!token) return res.status(401).json({ error: 'Authentication required' });
      const payload = jwt.verify(token, jwtSecret, { algorithms: [ALGORITHM] });
      const employee = await Employee.findById(payload.sub);
      if (!employee?.active) return res.status(401).json({ error: 'Account unavailable' });
      if ((payload.sv ?? 0) !== (employee.sessionVersion ?? 0))
        return res.status(401).json({ error: 'Session ended; please sign in again' });
      req.employee = employee;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid session' });
    }
  };
}

export function requireRole(...roles) {
  return (req, res, next) =>
    roles.includes(req.employee.role) ? next() : res.status(403).json({ error: 'Not allowed' });
}
