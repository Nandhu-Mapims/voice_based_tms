// WATI delivery-status webhooks. WATI does not sign them, so the URL carries a secret token
// (WATI_WEBHOOK_TOKEN): POST /api/webhooks/wati/<token>. The token is redacted from request logs.
// Reports only update delivery status; they never change a ticket. Repeats are ignored.
import crypto from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { wrap } from '../http.js';
import { applyDeliveryReport } from '../notifications/delivery.js';

const MAX_EVENTS_PER_REQUEST = 100;

function sameSecret(given, expected) {
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

export function webhookRoutes({ config, logger }) {
  const router = express.Router();
  router.post(
    '/webhooks/wati/:token',
    // Generous: WATI may send bursts, but a stranger cannot flood the database.
    rateLimit({
      windowMs: 60 * 1000,
      limit: 1200,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    wrap(async (req, res) => {
      const expected = config.wati.webhookToken;
      if (!expected || !sameSecret(req.params.token, expected))
        return res.status(404).json({ error: 'Not found' });
      const events = (Array.isArray(req.body) ? req.body : [req.body]).slice(
        0,
        MAX_EVENTS_PER_REQUEST,
      );
      const results = { applied: 0, duplicate: 0, unmatched: 0, ignored: 0 };
      for (const event of events) results[await applyDeliveryReport(event)] += 1;
      if (results.unmatched)
        logger?.warn(
          { alert: 'wati', unmatched: results.unmatched },
          'WATI report for an unknown message',
        );
      // Always 200 for a valid token, so WATI does not keep resending reports we already have.
      res.json({ ok: true, ...results });
    }),
  );
  return router;
}
