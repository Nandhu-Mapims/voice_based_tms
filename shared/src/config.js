// One place that reads and validates environment variables for the server, worker and scripts.
// Every variable is documented in server/.env.example.
import dotenv from 'dotenv';

const NODE_ENVS = ['development', 'test', 'production'];
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];
const DEV_MONGO_URI = 'mongodb://localhost:27017/voice_tickets';
const MIN_SECRET_LENGTH = 32;

export class ConfigError extends Error {
  constructor(problems) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Loads a .env file from the current directory into process.env, if one exists. */
export function loadEnvFile() {
  dotenv.config();
}

function readDefaultPassword(env, problems) {
  const value = env.DEFAULT_PASSWORD ?? '';
  if (value && (value.length < 8 || value.length > 200))
    problems.push('DEFAULT_PASSWORD must have 8 to 200 characters');
  return value;
}

function readInt(env, name, fallback, problems, min = 0) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    problems.push(`${name} must be a whole number of at least ${min}`);
    return fallback;
  }
  return value;
}

function readNumber(env, name, fallback, problems, min = 0) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min) {
    problems.push(`${name} must be a number of at least ${min}`);
    return fallback;
  }
  return value;
}

function readBool(env, name, fallback, problems) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  problems.push(`${name} must be true or false`);
  return fallback;
}

// Express "trust proxy": a hop count behind the reverse proxy, or a named/subnet list.
function readTrustProxy(raw, problems) {
  if (raw === undefined || raw === '' || raw === 'false') return false;
  if (raw === 'true') {
    problems.push(
      'TRUST_PROXY=true lets any client spoof its IP; set the number of proxies, e.g. 1',
    );
    return false;
  }
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

const SARVAM_URL = 'https://api.sarvam.ai/speech-to-text';
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
// An HTTPS URL; plain http only for a localhost stand-in in tests and development.
function readServiceUrl(env, name, fallback, isProduction, problems) {
  const raw = env[name];
  if (!raw) return fallback;
  let url;
  try {
    url = new URL(raw);
  } catch {
    problems.push(`${name} must be a URL`);
    return fallback;
  }
  if (url.protocol !== 'https:' && !(url.hostname === 'localhost' && !isProduction)) {
    problems.push(`${name} must use https (http only for localhost outside production)`);
    return fallback;
  }
  return url.href.replace(/\/$/, '');
}

const MIN_WEBHOOK_TOKEN_LENGTH = 32;

function readOrigins(raw, problems) {
  const origins = String(raw || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  for (const origin of origins) {
    if (!isOrigin(origin))
      problems.push(`CLIENT_ORIGIN entry "${origin}" must be an origin such as https://host:port`);
  }
  return origins;
}

function isOrigin(value) {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ requireJwtSecret?: boolean }} options  The API needs the JWT secret; scripts and the worker do not.
 */
export function loadConfig(env = process.env, { requireJwtSecret = false } = {}) {
  const problems = [];

  const nodeEnv = env.NODE_ENV || 'development';
  if (!NODE_ENVS.includes(nodeEnv))
    problems.push(`NODE_ENV must be one of ${NODE_ENVS.join(', ')}`);
  const isProduction = nodeEnv === 'production';

  const mongoUri = env.MONGO_URI || (isProduction ? '' : DEV_MONGO_URI);
  if (!mongoUri) problems.push('MONGO_URI is required in production');

  const jwtSecret = env.JWT_SECRET || '';
  if (requireJwtSecret) {
    if (jwtSecret.length < MIN_SECRET_LENGTH)
      problems.push(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
    else if (jwtSecret.startsWith('replace-with'))
      problems.push('JWT_SECRET still holds the example value; generate a random secret');
  }

  const logLevel = env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info');
  if (!LOG_LEVELS.includes(logLevel))
    problems.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);

  const config = {
    nodeEnv,
    isProduction,
    port: readInt(env, 'PORT', 2005, problems, 1),
    logLevel,
    trustProxy: readTrustProxy(env.TRUST_PROXY, problems),
    clientOrigins: readOrigins(env.CLIENT_ORIGIN, problems),
    jwtSecret,
    mongo: {
      uri: mongoUri,
      autoIndex: readBool(env, 'MONGO_AUTO_INDEX', !isProduction, problems),
    },
    rateLimit: {
      windowMs: readInt(env, 'RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000, problems, 1000),
      max: readInt(env, 'RATE_LIMIT_MAX', 1000, problems, 1),
      loginWindowMs: readInt(env, 'LOGIN_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000, problems, 1000),
      loginMaxPerAccount: readInt(env, 'LOGIN_RATE_LIMIT_PER_ACCOUNT', 10, problems, 1),
      loginMaxPerIp: readInt(env, 'LOGIN_RATE_LIMIT_PER_IP', 100, problems, 1),
    },
    accounts: {
      // The shared first password: an account without its own password (new, imported, or reset
      // by an admin) signs in with it and must choose its own before anything else. Empty: such
      // accounts cannot sign in.
      defaultPassword: readDefaultPassword(env, problems),
      // Consecutive wrong passwords before the account is locked, and for how long.
      lockoutThreshold: readInt(env, 'LOGIN_LOCKOUT_THRESHOLD', 10, problems, 3),
      lockoutMinutes: readInt(env, 'LOGIN_LOCKOUT_MINUTES', 15, problems, 1),
      // How long a sign-in lasts before the employee must sign in again.
      sessionHours: readInt(env, 'SESSION_HOURS', 8, problems, 1),
      // Admins must use a second step (an authenticator app code) before any admin work.
      adminMfaRequired: readBool(env, 'ADMIN_MFA_REQUIRED', isProduction, problems),
    },
    sarvam: {
      apiKey: env.SARVAM_API_KEY || '',
      model: env.SARVAM_MODEL || 'saaras:v4',
      url: readServiceUrl(env, 'SARVAM_URL', SARVAM_URL, isProduction, problems),
      // Per attempt; the whole request, retries included, stops at twice this.
      timeoutMs: readInt(env, 'SARVAM_TIMEOUT_MS', 15000, problems, 1000),
      maxAttempts: readInt(env, 'SARVAM_MAX_ATTEMPTS', 3, problems, 1),
      // Voice is paused for everyone this long after an invalid key or exhausted credits.
      pauseMinutes: readInt(env, 'SARVAM_PAUSE_MINUTES', 10, problems, 1),
      // Recording pieces (up to 25 s each; a 2-minute recording is five) one employee may send
      // per 10 minutes.
      perEmployeeLimit: readInt(env, 'SARVAM_RATE_LIMIT_PER_EMPLOYEE', 40, problems, 1),
      // For the usage page's cost estimate only (INR per minute of audio, before GST).
      costPerMinute: readNumber(env, 'SARVAM_COST_PER_MINUTE_INR', 0.49, problems, 0),
    },
    // Optional AI department suggestion (Gemini), asked only when the keyword rules are unsure and
    // the admin switch on the Routing page is on. Empty key: rules only.
    gemini: {
      apiKey: env.GEMINI_API_KEY || '',
      // One model or several, comma-separated: the next answers when one is over its limit or busy.
      model: env.GEMINI_MODEL || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.6-flash',
      url: readServiceUrl(env, 'GEMINI_URL', GEMINI_URL, isProduction, problems),
      // Suggestions one employee may ask for per 10 minutes; past it the form uses the rules only.
      perEmployeeLimit: readInt(env, 'GEMINI_RATE_LIMIT_PER_EMPLOYEE', 30, problems, 1),
    },
    // Virus check for attachments through clamd. Empty host: no check (see docs/security.md).
    clamav: {
      host: env.CLAMAV_HOST || '',
      port: readInt(env, 'CLAMAV_PORT', 3310, problems, 1),
      timeoutMs: readInt(env, 'CLAMAV_TIMEOUT_MS', 15000, problems, 1000),
    },
    // Links in messages point here (the address staff open the app at).
    publicAppUrl: readServiceUrl(env, 'APP_PUBLIC_URL', '', isProduction, problems),
    // WhatsApp through WATI. Without a URL and token only in-app alerts are sent.
    wati: {
      // The workspace's REST host, e.g. https://live-mt-server.wati.io (WATI dashboard, API Docs).
      apiUrl: readServiceUrl(env, 'WATI_API_URL', '', isProduction, problems),
      token: env.WATI_API_TOKEN || '',
      // Secret part of the status webhook URL: WATI does not sign its webhooks.
      webhookToken: env.WATI_WEBHOOK_TOKEN || '',
      timeoutMs: readInt(env, 'WATI_TIMEOUT_MS', 15000, problems, 1000),
      maxAttempts: readInt(env, 'WATI_MAX_ATTEMPTS', 5, problems, 1),
    },
  };
  if (config.accounts.sessionHours > 12) problems.push('SESSION_HOURS must be at most 12');
  if (Boolean(config.wati.apiUrl) !== Boolean(config.wati.token))
    problems.push('WATI_API_URL and WATI_API_TOKEN must be set together');
  if (config.wati.webhookToken && config.wati.webhookToken.length < MIN_WEBHOOK_TOKEN_LENGTH)
    problems.push(`WATI_WEBHOOK_TOKEN must be at least ${MIN_WEBHOOK_TOKEN_LENGTH} characters`);

  if (problems.length) throw new ConfigError(problems);
  return deepFreeze(config);
}

function deepFreeze(value) {
  for (const child of Object.values(value)) {
    if (child && typeof child === 'object') deepFreeze(child);
  }
  return Object.freeze(value);
}

/** Describes a MongoDB URI without its credentials, for logs. */
export function describeMongoUri(uri) {
  try {
    const url = new URL(uri);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return 'invalid MongoDB URI';
  }
}
