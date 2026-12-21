import express from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { MAX_AUDIO_BYTES } from '../speech/audio.js';
import { SPEECH_LANGUAGES, SPEECH_MODES } from '../speech/sarvam.js';
import { speechUsage } from '../speech/usage.js';

// Audio stays in memory for the Sarvam call and is never written to disk or logged. The format
// is decided from the bytes, so the browser's label is not trusted.
const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1, fields: 5 },
});

const PERIODS = [7, 30, 90];

export function transcriptionRoutes({ config, requireAuth, speech }) {
  const router = express.Router();
  // Each recording costs money; one employee cannot send an unbounded number.
  const perEmployee = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: config.sarvam.perEmployeeLimit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `employee:${req.employee.id}`,
    handler: (req, res) =>
      res.status(429).json({
        error: 'Too many recordings in a short time. Please type the issue.',
        code: 'VOICE_LIMIT',
        requestId: req.id,
      }),
  });

  // Lets the form hide the record button while voice is unavailable.
  router.get('/transcribe/status', requireAuth, (_req, res) => {
    const { available, until } = speech.status();
    res.json({ available, ...(until && { until }) });
  });

  router.post(
    '/transcribe',
    requireAuth,
    perEmployee,
    audioUpload.single('audio'),
    wrap(async (req, res) => {
      if (!req.file?.size)
        throw new HttpError(400, 'Attach a recording (10 MB at most)', 'AUDIO_UNREADABLE');
      const languageCode = SPEECH_LANGUAGES.includes(req.body?.languageCode)
        ? req.body.languageCode
        : 'unknown';
      const mode = SPEECH_MODES.includes(req.body?.mode) ? req.body.mode : 'transcribe';
      res.json(
        await speech.transcribe({
          employee: req.employee,
          buffer: req.file.buffer,
          languageCode,
          mode,
        }),
      );
    }),
  );

  // ---- Admin: usage, cost and keyterms ----
  router.use('/voice', requireAuth, requireRole('ADMIN'));

  router.get(
    '/voice/usage',
    wrap(async (req, res) => {
      const days = PERIODS.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
      res.json({
        status: speech.status(),
        ...(await speechUsage({ days, costPerMinute: config.sarvam.costPerMinute })),
      });
    }),
  );

  router.get(
    '/voice/settings',
    wrap(async (_req, res) =>
      res.json({ keyterms: await speech.keyterms(), model: config.sarvam.model }),
    ),
  );

  router.put(
    '/voice/settings',
    wrap(async (req, res) => {
      const reason =
        typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
      res.json({
        keyterms: await speech.setKeyterms(
          req.body?.keyterms,
          req.employee._id,
          reason || undefined,
        ),
      });
    }),
  );

  // After the key is fixed or credits are added, admins need not wait out the pause.
  router.post(
    '/voice/resume',
    wrap(async (req, res) => {
      speech.resume();
      await recordAudit({ actor: req.employee._id, action: 'SPEECH_RESUMED', entity: 'Setting' });
      res.json(speech.status());
    }),
  );

  return router;
}
