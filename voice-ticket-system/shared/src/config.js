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
// Only for pointing tests at a local stand-in; production always uses Sarvam over HTTPS.
function readSarvamUrl(raw, isProduction, problems) {
  if (!raw) return SARVAM_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    problems.push('SARVAM_URL must be a URL');
    return SARVAM_URL;
  }
  if (url.protocol !== 'https:' && !(url.hostname === 'localhost' && !isProduction)) {
    problems.push('SARVAM_URL must use https (http only for localhost outside production)');
    return SARVAM_URL;
  }
  return url.href;
}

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
      // Lifetime of an admin-issued activation or reset code.
      accessCodeTtlHours: readInt(env, 'ACCESS_CODE_TTL_HOURS', 72, problems, 1),
      // Consecutive wrong passwords before the account is locked, and for how long.
      lockoutThreshold: readInt(env, 'LOGIN_LOCKOUT_THRESHOLD', 10, problems, 3),
      lockoutMinutes: readInt(env, 'LOGIN_LOCKOUT_MINUTES', 15, problems, 1),
    },
    sarvam: {
      apiKey: env.SARVAM_API_KEY || '',
      model: env.SARVAM_MODEL || 'saaras:v4',
      url: readSarvamUrl(env.SARVAM_URL, isProduction, problems),
      // Per attempt; the whole request, retries included, stops at twice this.
      timeoutMs: readInt(env, 'SARVAM_TIMEOUT_MS', 15000, problems, 1000),
      maxAttempts: readInt(env, 'SARVAM_MAX_ATTEMPTS', 3, problems, 1),
      // Voice is paused for everyone this long after an invalid key or exhausted credits.
      pauseMinutes: readInt(env, 'SARVAM_PAUSE_MINUTES', 10, problems, 1),
      // Recordings one employee may send per 10 minutes.
      perEmployeeLimit: readInt(env, 'SARVAM_RATE_LIMIT_PER_EMPLOYEE', 20, problems, 1),
      // For the usage page's cost estimate only (INR per minute of audio, before GST).
      costPerMinute: readNumber(env, 'SARVAM_COST_PER_MINUTE_INR', 0.49, problems, 0),
    },
  };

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
