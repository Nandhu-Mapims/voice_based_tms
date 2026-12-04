// Admin: system status (queues, worker), retention values and the history of every admin setting (who saved which version, why).
import express from 'express';
import { diffFields, recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { SettingVersion } from '../models.js';
import { queueStatus } from '../ops/status.js';
import {
  cleanRetention,
  RETENTION_LIMITS,
  retentionSettings,
  saveRetention,
} from '../settings/retention.js';
import { VERSIONED_SETTINGS } from '../settings/store.js';

const readReason = (body) => {
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 3) throw new HttpError(400, 'A reason is required');
  return reason.slice(0, 500);
};

export function settingsRoutes({ config, requireAuth }) {
  const router = express.Router();
  router.use('/settings', requireAuth, requireRole('ADMIN'));

  // Queues, worker heartbeat and the security switches this server runs with.
  router.get(
    '/settings/status',
    wrap(async (_req, res) =>
      res.json({
        ...(await queueStatus()),
        security: {
          adminMfaRequired: config.accounts.adminMfaRequired,
          sessionHours: config.accounts.sessionHours,
          virusCheck: Boolean(config.clamav.host),
          whatsappConfigured: Boolean(config.wati.apiUrl && config.wati.token),
          speechConfigured: Boolean(config.sarvam.apiKey),
        },
      }),
    ),
  );

  router.get(
    '/settings/retention',
    wrap(async (_req, res) =>
      res.json({ settings: await retentionSettings(), limits: RETENTION_LIMITS }),
    ),
  );

  router.put(
    '/settings/retention',
    wrap(async (req, res) => {
      const reason = readReason(req.body);
      const before = await retentionSettings();
      const after = cleanRetention(req.body?.settings);
      const changes = diffFields(before, after, Object.keys(RETENTION_LIMITS));
      if (Object.keys(changes).length) {
        await saveRetention(after, req.employee._id, reason);
        await recordAudit({
          actor: req.employee._id,
          action: 'RETENTION_UPDATED',
          entity: 'RetentionSettings',
          changes,
          reason,
        });
      }
      res.json({ settings: await retentionSettings(), limits: RETENTION_LIMITS });
    }),
  );

  // Versions of one setting, newest first, each with the value saved.
  router.get(
    '/settings/history',
    wrap(async (req, res) => {
      const setting = req.query.setting;
      if (!setting) {
        const latest = await SettingVersion.aggregate([
          { $sort: { setting: 1, version: -1 } },
          { $group: { _id: '$setting', version: { $first: '$version' }, at: { $first: '$at' } } },
        ]);
        const byId = new Map(latest.map((row) => [row._id, row]));
        return res.json(
          Object.entries(VERSIONED_SETTINGS).map(([id, label]) => ({
            setting: id,
            label,
            version: byId.get(id)?.version ?? 0,
            at: byId.get(id)?.at ?? null,
          })),
        );
      }
      if (!VERSIONED_SETTINGS[setting]) throw new HttpError(400, 'Unknown setting');
      res.json(
        await SettingVersion.find({ setting })
          .sort({ version: -1 })
          .limit(50)
          .populate('editor', 'employeeId name')
          .lean(),
      );
    }),
  );

  return router;
}
