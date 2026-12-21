import crypto from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import multer from 'multer';
import { pinoHttp } from 'pino-http';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { isDatabaseReady } from './db.js';
import { requireAuth as createRequireAuth } from './auth.js';
import { createFileScanner } from './scan.js';
import { identityRoutes } from './routes/identity.js';
import { transcriptionRoutes } from './routes/transcription.js';
import { routingRoutes } from './routes/routing.js';
import { ticketRoutes } from './routes/tickets.js';
import { masterRoutes } from './routes/masters.js';
import { importRoutes } from './routes/imports.js';
import { slaRoutes } from './routes/sla.js';
import { reportRoutes } from './routes/reports.js';
import { settingsRoutes } from './routes/settings.js';
import { notificationRoutes } from './routes/notifications.js';
import { webhookRoutes } from './routes/webhooks.js';
import { ticketHooks } from './models.js';
import { dispatchSoon } from './notifications/dispatch.js';
import { HttpError } from './http.js';
import { createSpeechService } from './speech/service.js';
import { cachedClassifier } from './routing/classifier.js';
import { createGeminiClassifier } from './routing/gemini.js';

const REQUEST_ID_PATTERN = /^[\w.-]{1,64}$/;
const tooManyRequests = { error: 'Too many requests. Please wait and try again.' };

// The webhook URL carries a secret; it must not reach the logs.
export const redactUrl = (url) =>
  String(url).replace(/(\/webhooks\/wati\/)[^/?#]+/, '$1[redacted]');

function requestLogger(logger) {
  return pinoHttp({
    logger,
    // Reuse a well-formed X-Request-Id from the reverse proxy; otherwise create one.
    genReqId(req, res) {
      const incoming = req.headers['x-request-id'];
      const id =
        typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming)
          ? incoming
          : crypto.randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    // Log only what is needed to trace a request; never headers or bodies.
    serializers: {
      req: (req) => ({
        id: req.id,
        method: req.method,
        url: redactUrl(req.originalUrl ?? req.url),
      }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
    customLogLevel: (_req, res, err) =>
      err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    autoLogging: { ignore: (req) => req.url.startsWith('/health/') },
  });
}

function loginLimiters(settings) {
  const common = {
    windowMs: settings.loginWindowMs,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: tooManyRequests,
  };
  // Many employees may share one hospital NAT address, so the tight limit is per account and
  // address, and a looser per-address limit stops one client from guessing across accounts.
  return [
    rateLimit({
      ...common,
      limit: settings.loginMaxPerAccount,
      keyGenerator: (req) =>
        `${ipKeyGenerator(req.ip)}|${String(req.body?.employeeId ?? '')
          .trim()
          .toLowerCase()
          .slice(0, 64)}`,
    }),
    rateLimit({ ...common, limit: settings.loginMaxPerIp }),
  ];
}

/**
 * Builds the Express app without connecting to MongoDB, so tests can exercise it directly.
 * @param {{ config: ReturnType<typeof import('@vts/shared/config').loadConfig>, logger: import('pino').Logger, speechClient?: { transcribe: Function }, routingClassifier?: { name: string, version: string, classify: Function } }} deps
 *   speechClient replaces the Sarvam client in tests. routingClassifier is the optional AI
 *   routing adapter (see routing/classifier.js); without one, Gemini is used when
 *   GEMINI_API_KEY is set.
 */
export function createApp({ config, logger, speechClient, routingClassifier }) {
  const app = express();
  const classifier =
    routingClassifier ??
    (config.gemini?.apiKey ? cachedClassifier(createGeminiClassifier(config.gemini)) : undefined);
  app.set('trust proxy', config.trustProxy);
  app.use(requestLogger(logger));
  app.use(helmet());

  // Health checks are for the container runtime and are not routed by the reverse proxy.
  app.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', async (_req, res) => {
    const mongo = (await isDatabaseReady()) ? 'ok' : 'unavailable';
    res.status(mongo === 'ok' ? 200 : 503).json({
      status: mongo === 'ok' ? 'ok' : 'unavailable',
      checks: { mongo },
    });
  });

  const api = express.Router();
  // An empty CLIENT_ORIGIN means same-origin only (the reverse proxy serves the client and API).
  api.use(cors({ origin: config.clientOrigins.length ? config.clientOrigins : false }));
  api.use(express.json({ limit: '100kb' }));
  // Sessions, two-step setup keys, tickets and exports must not stay in browser or proxy caches.
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // Before the general limit: WATI's delivery reports come in bursts from a few addresses.
  api.use(webhookRoutes({ config, logger }));
  api.use(
    rateLimit({
      windowMs: config.rateLimit.windowMs,
      limit: config.rateLimit.max,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: tooManyRequests,
    }),
  );

  const requireAuth = createRequireAuth(config);
  api.use(identityRoutes({ config, requireAuth, loginLimiters: loginLimiters(config.rateLimit) }));
  const speech = createSpeechService({ settings: config.sarvam, logger, client: speechClient });
  api.use(transcriptionRoutes({ config, requireAuth, speech }));
  const fileScanner = createFileScanner(config.clamav, logger);
  api.use(
    ticketRoutes({
      requireAuth,
      logger,
      routingClassifier: classifier,
      fileScanner,
      classifierLimit: config.gemini?.perEmployeeLimit,
    }),
  );
  api.use(routingRoutes({ requireAuth, classifierAvailable: Boolean(classifier) }));
  api.use(masterRoutes({ config, requireAuth }));
  api.use(importRoutes({ requireAuth }));
  api.use(slaRoutes({ requireAuth }));
  api.use(notificationRoutes({ config, requireAuth }));
  api.use(reportRoutes({ requireAuth }));
  api.use(settingsRoutes({ config, requireAuth }));

  // Alerts for a saved ticket are written straight away; the worker catches anything missed.
  ticketHooks.afterSave = (ticketId) => dispatchSoon(ticketId, { config, logger });
  api.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api', api);

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

  // Express treats a four-parameter middleware as the error handler.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err); // a streamed download failed part-way
    const reply = (status, error, code) =>
      res.status(status).json({ error, ...(code && { code }), requestId: req.id });
    if (err instanceof HttpError) return reply(err.status, err.message, err.code);
    if (err instanceof multer.MulterError) return reply(400, err.message);
    if (err.type === 'entity.parse.failed') return reply(400, 'Request body is not valid JSON');
    if (err.type === 'entity.too.large') return reply(413, 'Request body is too large');
    if (err.name === 'CastError') return reply(400, 'Invalid identifier');
    if (err.name === 'ValidationError') return reply(400, 'Missing or invalid fields');
    if (err.code === 11000) return reply(409, 'Duplicate master record');
    if (err.name === 'VersionError')
      return reply(409, 'Someone else changed this ticket just now. Reload it and try again.');
    res.err = err; // pino-http logs it once, on the response line, with the request id.
    reply(500, 'Request could not be completed');
  });

  return app;
}
