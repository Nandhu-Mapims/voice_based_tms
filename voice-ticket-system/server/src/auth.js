import jwt from 'jsonwebtoken';
import { mfaRequiredFor } from './mfa.js';
import { Employee } from './models.js';

const ALGORITHM = 'HS256';
// Between the password and the authenticator code.
const MFA_CHALLENGE_LIFETIME = '5m';
const MFA_CHALLENGE = 'mfa-challenge';

/** A session token. `mfa` records that this sign-in passed the authenticator step. */
export function signSession(employee, { jwtSecret, accounts }, { mfa = false } = {}) {
  const payload = { sub: String(employee.id), sv: employee.sessionVersion ?? 0 };
  if (mfa) payload.mfa = true;
  return jwt.sign(payload, jwtSecret, {
    algorithm: ALGORITHM,
    expiresIn: `${accounts.sessionHours}h`,
  });
}

/** A short-lived token that only proves the password step; it is not a session. */
export const signMfaChallenge = (employee, jwtSecret) =>
  jwt.sign(
    { sub: String(employee.id), sv: employee.sessionVersion ?? 0, use: MFA_CHALLENGE },
    jwtSecret,
    {
      algorithm: ALGORITHM,
      expiresIn: MFA_CHALLENGE_LIFETIME,
    },
  );

/** The employee id from a valid challenge token, or null. */
export function readMfaChallenge(token, jwtSecret) {
  try {
    const payload = jwt.verify(String(token ?? ''), jwtSecret, { algorithms: [ALGORITHM] });
    return payload.use === MFA_CHALLENGE ? payload : null;
  } catch {
    return null;
  }
}

/**
 * `requireAuth` checks the session on every request: the account is reloaded, so a role change
 * applies at once, and a changed sessionVersion ends the session. An admin who must use two-step
 * sign-in but whose session did not pass it is refused everywhere except `requireAuth.setup`
 * routes (who am I, setting up the app, changing the password).
 */
export function requireAuth({ jwtSecret, accounts }) {
  const check = (allowMfaSetup) => async (req, res, next) => {
    try {
      const token = /^Bearer (.+)$/i.exec(req.get('authorization') || '')?.[1];
      if (!token) return res.status(401).json({ error: 'Authentication required' });
      const payload = jwt.verify(token, jwtSecret, { algorithms: [ALGORITHM] });
      if (payload.use) return res.status(401).json({ error: 'Invalid session' });
      const employee = await Employee.findById(payload.sub);
      if (!employee?.active) return res.status(401).json({ error: 'Account unavailable' });
      if ((payload.sv ?? 0) !== (employee.sessionVersion ?? 0))
        return res.status(401).json({ error: 'Session ended; please sign in again' });
      req.employee = employee;
      req.sessionMfa = payload.mfa === true;
      if (!allowMfaSetup && mfaRequiredFor(employee, accounts) && !req.sessionMfa)
        return res.status(403).json({
          error: 'Set up two-step sign-in on the Account page before using admin access',
          code: 'MFA_SETUP_REQUIRED',
        });
      next();
    } catch {
      res.status(401).json({ error: 'Invalid session' });
    }
  };
  const middleware = check(false);
  middleware.setup = check(true);
  return middleware;
}

export function requireRole(...roles) {
  return (req, res, next) =>
    roles.includes(req.employee.role) ? next() : res.status(403).json({ error: 'Not allowed' });
}
