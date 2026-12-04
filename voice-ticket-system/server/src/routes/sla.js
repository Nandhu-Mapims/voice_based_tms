// Admin SLA policy: targets per priority, default working hours, auto-close and reopen window.
// A change applies to tickets as departments receive them (or when their priority or department
// changes); due times already set are not moved.
import express from 'express';
import { diffFields, recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { cleanSlaPolicy, DEFAULT_SLA_POLICY, saveSlaPolicy, slaPolicy } from '../sla/policy.js';

const POLICY_FIELDS = [
  'targets',
  'defaultHours',
  'autoCloseResolvedAfterDays',
  'reopenWindowDays',
  'warnAtPercent',
];

export function slaRoutes({ requireAuth }) {
  const router = express.Router();
  router.use('/sla', requireAuth, requireRole('ADMIN'));

  router.get(
    '/sla/policy',
    wrap(async (_req, res) =>
      res.json({ policy: await slaPolicy(), defaults: DEFAULT_SLA_POLICY }),
    ),
  );

  // Targets and closure rules are management decisions: a reason is required and audited.
  router.put(
    '/sla/policy',
    wrap(async (req, res) => {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3) throw new HttpError(400, 'A reason is required');
      if (reason.length > 500)
        throw new HttpError(400, 'The reason must be at most 500 characters');
      const before = await slaPolicy();
      const after = cleanSlaPolicy(req.body?.policy, before);
      const changes = diffFields(before, after, POLICY_FIELDS);
      if (Object.keys(changes).length) {
        await saveSlaPolicy(after, req.employee._id, reason);
        await recordAudit({
          actor: req.employee._id,
          action: 'SLA_POLICY_UPDATED',
          entity: 'SlaPolicy',
          changes,
          reason,
        });
      }
      res.json({ policy: await slaPolicy(), defaults: DEFAULT_SLA_POLICY });
    }),
  );
  return router;
}
