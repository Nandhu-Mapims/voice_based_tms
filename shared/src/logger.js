// Structured JSON logs. Never log passwords, tokens, raw audio or patient details;
// the redaction list below is a safety net, not permission to pass secrets to the logger.
import pino from 'pino';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  'passwordHash',
  'token',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.jwtSecret',
  '*.apiKey',
  'defaultPassword',
  '*.defaultPassword',
  'newPassword',
  '*.newPassword',
  // Two-step sign-in: the authenticator key and the password-step token.
  'secret',
  '*.secret',
  'mfaToken',
  '*.mfaToken',
];

/** @param {{ level?: string, service: string }} options */
export function createLogger({ level = 'info', service }) {
  return pino({
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  });
}
