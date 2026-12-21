import jwt from 'jsonwebtoken';
import { mfaRequiredFor } from './mfa.js';
import { Employee } from './models.js';

const ALGORITHM = 'HS256';
// Between the password and the authenticator code.
const MFA_CHALLENGE_LIFETIME = '5m';
const MFA_CHALLENGE = 'mfa-challenge';

/**
 * A session token. `mfa` records that this sign-in passed the authenticator step; `pc` that it
 * used the default password, so it may only choose a password. Setting one bumps sessionVersion,
 * which ends every `pc` session.
 */
export function signSession(
  employee,
  { jwtSecret, accounts },
  { mfa = false, passwordChange = false } = {},
) {
  const payload = { sub: String(employee.id), sv: employee.sessionVersion ?? 0 };
  if (mfa) payload.mfa = true;
  if (passwordChange) payload.pc = true;
  return jwt.sign(payload, jwtSecret, {
    algorithm: ALGORITHM,
    expiresIn: `${accounts.sessionHours}h`,
  });
}

/** A short-lived token that only proves the password step; it is not a session. */
export function signMfaChallenge(employee, jwtSecret, { passwordChange = false } = {}) {
  const payload = {
    sub: String(employee.id),
    sv: employee.sessionVersion ?? 0,
    use: MFA_CHALLENGE,
  };
  if (passwordChange) payload.pc = true;
  return jwt.sign(payload, jwtSecret, {
    algorithm: ALGORITHM,
    expiresIn: MFA_CHALLENGE_LIFETIME,
  });
}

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
 * applies at once, and a changed sessionVersion ends the session.
 * - A session signed in with the default password is refused everywhere except
 *   `requireAuth.password` routes (who am I, changing the password).
 * - An admin who must use two-step sign-in but whose session did not pass it is refused everywhere
 *   except `requireAuth.setup` routes (setting up the app) and `requireAuth.password` routes.
 */
export function requireAuth({ jwtSecret, accounts }) {
  const check = (level) => async (req, res, next) => {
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
      req.passwordChange = payload.pc === true;
      if (level !== 'password' && req.passwordChange)
        return res.status(403).json({
          error: 'Choose your own password before using the helpdesk',
          code: 'PASSWORD_CHANGE_REQUIRED',
        });
      if (level === 'full' && mfaRequiredFor(employee, accounts) && !req.sessionMfa)
        return res.status(403).json({
          error: 'Set up two-step sign-in on the Account page before using admin access',
          code: 'MFA_SETUP_REQUIRED',
        });
      next();
    } catch {
      res.status(401).json({ error: 'Invalid session' });
    }
  };
  const middleware = check('full');
  middleware.setup = check('setup');
  middleware.password = check('password');
  return middleware;
}

export function requireRole(...roles) {
  return (req, res, next) =>
    roles.includes(req.employee.role) ? next() : res.status(403).json({ error: 'Not allowed' });
}
