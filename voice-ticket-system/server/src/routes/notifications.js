// In-app alerts for everyone, the employee's own WhatsApp settings, and the admin delivery view.
import express from 'express';
import mongoose from 'mongoose';
import { diffFields, recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { Department, Employee, Notification, WebhookEvent } from '../models.js';
import { whatsappPausedUntil } from '../notifications/delivery.js';
import { NOTIFICATION_KINDS, WHATSAPP_ONLY } from '../notifications/rules.js';
import {
  cleanNotificationSettings,
  notificationSettings,
  saveNotificationSettings,
  whatsappConfigured,
} from '../notifications/settings.js';

const DAY = 24 * 60 * 60 * 1000;
const LIST_LIMIT = 50;
const DELIVERY_STATUSES = [
  'PENDING',
  'UNCERTAIN',
  'ACCEPTED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SKIPPED',
];
const RETRYABLE = ['FAILED', 'UNCERTAIN', 'SKIPPED'];

/** "+91 ••••• •3210": enough to recognise a number on screen, not to copy it. */
const maskPhone = (phone) => (phone ? `${phone.slice(0, 3)} ••••• •${phone.slice(-4)}` : null);
const maskTarget = (to) => (to ? maskPhone(`+${to}`) : null);

export function notificationRoutes({ config, requireAuth }) {
  const router = express.Router();

  // ---- The signed-in employee's alerts ----
  router.get(
    '/notifications',
    requireAuth,
    wrap(async (req, res) => {
      const items = await Notification.find({ recipient: req.employee._id, channel: 'IN_APP' })
        .sort({ createdAt: -1 })
        .limit(LIST_LIMIT)
        .select('kind ticket ticketNumber department createdAt readAt')
        .lean();
      res.json(items);
    }),
  );

  router.get(
    '/notifications/summary',
    requireAuth,
    wrap(async (req, res) => {
      const unread = await Notification.countDocuments({
        recipient: req.employee._id,
        channel: 'IN_APP',
        readAt: null,
      });
      res.json({ unread });
    }),
  );

  // { ids: [...] } or { all: true }
  router.post(
    '/notifications/read',
    requireAuth,
    wrap(async (req, res) => {
      const filter = { recipient: req.employee._id, channel: 'IN_APP', readAt: null };
      if (req.body?.all !== true) {
        const ids = req.body?.ids;
        if (
          !Array.isArray(ids) ||
          ids.length > 200 ||
          !ids.every((id) => mongoose.isValidObjectId(id))
        )
          throw new HttpError(400, 'ids must be a list of alert ids, or send { all: true }');
        filter._id = { $in: ids };
      }
      const { modifiedCount } = await Notification.updateMany(filter, {
        $set: { readAt: new Date() },
      });
      res.json({ marked: modifiedCount });
    }),
  );

  // ---- The employee's own WhatsApp settings ----
  router.get(
    '/me/notifications',
    requireAuth,
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.employee._id)
        .select('phone phoneVerified whatsappOptOut')
        .lean();
      const settings = await notificationSettings();
      res.json({
        phone: maskPhone(employee.phone),
        phoneVerified: Boolean(employee.phoneVerified),
        whatsappOptOut: Boolean(employee.whatsappOptOut),
        whatsappAvailable: settings.whatsappEnabled && whatsappConfigured(config),
      });
    }),
  );

  // { whatsappOptOut?: boolean, confirmPhone?: true }: confirming says "WhatsApp messages to
  // this number reach me". A wrong number is corrected by an admin.
  router.patch(
    '/me/notifications',
    requireAuth,
    wrap(async (req, res) => {
      const employee = await Employee.findById(req.employee._id);
      const updates = {};
      if (req.body?.whatsappOptOut !== undefined) {
        if (typeof req.body.whatsappOptOut !== 'boolean')
          throw new HttpError(400, 'whatsappOptOut must be true or false');
        updates.whatsappOptOut = req.body.whatsappOptOut;
      }
      if (req.body?.confirmPhone === true) {
        if (!employee.phone)
          throw new HttpError(400, 'No mobile number on record; ask the helpdesk admin');
        if (!employee.phoneVerified)
          Object.assign(updates, { phoneVerified: true, phoneVerifiedBy: 'SELF' });
      }
      const changes = diffFields(employee.toObject(), updates, Object.keys(updates));
      if (Object.keys(changes).length) {
        employee.set(updates);
        await employee.save();
        await recordAudit({
          actor: employee._id,
          action: 'NOTIFICATION_PREFERENCES_UPDATED',
          entity: 'Employee',
          entityId: employee._id,
          changes,
        });
      }
      res.json({
        phone: maskPhone(employee.phone),
        phoneVerified: Boolean(employee.phoneVerified),
        whatsappOptOut: Boolean(employee.whatsappOptOut),
      });
    }),
  );

  // ---- Admin: settings, delivery dashboard, failed deliveries, contact health ----
  router.use('/notifications/admin', requireAuth, requireRole('ADMIN'));

  router.get(
    '/notifications/admin/overview',
    wrap(async (req, res) => {
      const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
      const since = new Date(Date.now() - days * DAY);
      const [settings, byStatus, skipped, inApp, noReport, unmatched] = await Promise.all([
        notificationSettings(),
        Notification.aggregate([
          { $match: { channel: 'WHATSAPP', createdAt: { $gte: since } } },
          { $group: { _id: '$status', n: { $sum: 1 } } },
        ]),
        Notification.aggregate([
          { $match: { channel: 'WHATSAPP', status: 'SKIPPED', createdAt: { $gte: since } } },
          { $group: { _id: '$error', n: { $sum: 1 } } },
        ]),
        Notification.aggregate([
          { $match: { channel: 'IN_APP', createdAt: { $gte: since } } },
          {
            $group: {
              _id: null,
              n: { $sum: 1 },
              read: { $sum: { $cond: [{ $ifNull: ['$readAt', false] }, 1, 0] } },
            },
          },
        ]),
        // Accepted by WATI a day ago and still no delivery report.
        Notification.countDocuments({
          channel: 'WHATSAPP',
          status: 'ACCEPTED',
          acceptedAt: { $lt: new Date(Date.now() - DAY) },
        }),
        WebhookEvent.countDocuments({ matched: false, receivedAt: { $gte: since } }),
      ]);
      const escalationContacts = await Employee.find({
        _id: { $in: settings.escalationContacts ?? [] },
      })
        .select('employeeId name active')
        .lean();
      res.json({
        days,
        escalationContacts,
        kinds: NOTIFICATION_KINDS.map((kind) => ({ kind, whatsappOnly: WHATSAPP_ONLY.has(kind) })),
        settings,
        whatsapp: {
          configured: whatsappConfigured(config),
          webhookConfigured: Boolean(config.wati.webhookToken),
          publicAppUrl: config.publicAppUrl || null,
          pausedUntil: whatsappPausedUntil(),
        },
        byStatus: Object.fromEntries(byStatus.map((row) => [row._id, row.n])),
        skipped: Object.fromEntries(skipped.map((row) => [row._id, row.n])),
        inApp: { sent: inApp[0]?.n ?? 0, read: inApp[0]?.read ?? 0 },
        acceptedNoReport: noReport,
        unmatchedReports: unmatched,
      });
    }),
  );

  router.put(
    '/notifications/admin/settings',
    wrap(async (req, res) => {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3) throw new HttpError(400, 'A reason is required');
      const before = await notificationSettings();
      const after = cleanNotificationSettings(req.body?.settings, {
        configured: whatsappConfigured(config),
      });
      if (after.escalationContacts.length) {
        const found = await Employee.countDocuments({
          _id: { $in: after.escalationContacts },
          active: true,
        });
        if (found !== after.escalationContacts.length)
          throw new HttpError(400, 'Escalation contacts must be active employees');
      }
      const changes = diffFields(before, after, [
        'whatsappEnabled',
        'templates',
        'escalationContacts',
      ]);
      if (Object.keys(changes).length) {
        await saveNotificationSettings(after, req.employee._id, reason);
        await recordAudit({
          actor: req.employee._id,
          action: 'NOTIFICATION_SETTINGS_UPDATED',
          entity: 'NotificationSettings',
          changes,
          reason: reason.slice(0, 500),
        });
      }
      res.json(await notificationSettings());
    }),
  );

  router.get(
    '/notifications/admin/deliveries',
    wrap(async (req, res) => {
      const status = req.query.status || 'FAILED';
      if (!DELIVERY_STATUSES.includes(status)) throw new HttpError(400, 'Unknown status');
      const rows = await Notification.find({ channel: 'WHATSAPP', status })
        .sort({ updatedAt: -1 })
        .limit(100)
        .populate('recipient', 'employeeId name')
        .select(
          'kind ticket ticketNumber recipient status template to attempts error provider createdAt updatedAt lastAttemptAt',
        )
        .lean();
      res.json(rows.map((row) => ({ ...row, to: maskTarget(row.to) })));
    }),
  );

  // Send again: after the template, the number or WATI has been fixed.
  router.post(
    '/notifications/admin/deliveries/:id/retry',
    wrap(async (req, res) => {
      if (!mongoose.isValidObjectId(req.params.id)) throw new HttpError(404, 'Not found');
      const message = await Notification.findOne({ _id: req.params.id, channel: 'WHATSAPP' });
      if (!message) throw new HttpError(404, 'Not found');
      if (!RETRYABLE.includes(message.status))
        throw new HttpError(409, 'Only failed, uncertain or skipped messages can be sent again');
      const recipient = await Employee.findById(message.recipient).select(
        'phone phoneVerified whatsappOptOut active',
      );
      if (
        !recipient?.active ||
        !recipient.phone ||
        !recipient.phoneVerified ||
        recipient.whatsappOptOut
      )
        throw new HttpError(409, 'The recipient has no verified number, opted out or has left');
      const from = message.status;
      message.set({
        status: 'PENDING',
        to: recipient.phone.replace(/^\+/, ''),
        attempts: 0,
        nextAttemptAt: new Date(),
        error: null,
      });
      await message.save();
      await recordAudit({
        actor: req.employee._id,
        action: 'NOTIFICATION_RETRIED',
        entity: 'Notification',
        entityId: message._id,
        changes: { status: { from, to: 'PENDING' } },
      });
      res.json({ ok: true });
    }),
  );

  // Who would miss WhatsApp alerts: HoDs and backups first, then everyone else in numbers.
  router.get(
    '/notifications/admin/contacts',
    wrap(async (_req, res) => {
      const departments = await Department.find({ receivesTickets: true, active: true })
        .select('name hod backupHod')
        .populate('hod backupHod', 'employeeId name phone phoneVerified whatsappOptOut active')
        .sort({ name: 1 })
        .lean();
      const health = (person) =>
        !person
          ? null
          : {
              _id: person._id,
              employeeId: person.employeeId,
              name: person.name,
              phone: maskPhone(person.phone),
              state: !person.active
                ? 'INACTIVE'
                : person.whatsappOptOut
                  ? 'OPTED_OUT'
                  : !person.phone
                    ? 'NO_NUMBER'
                    : person.phoneVerified
                      ? 'OK'
                      : 'NUMBER_NOT_VERIFIED',
            };
      const [counts] = await Employee.aggregate([
        { $match: { active: true } },
        {
          $group: {
            _id: null,
            active: { $sum: 1 },
            noNumber: { $sum: { $cond: [{ $ifNull: ['$phone', false] }, 0, 1] } },
            verified: { $sum: { $cond: ['$phoneVerified', 1, 0] } },
            optedOut: { $sum: { $cond: ['$whatsappOptOut', 1, 0] } },
          },
        },
      ]);
      res.json({
        departments: departments.map((d) => ({
          _id: d._id,
          name: d.name,
          hod: health(d.hod),
          backupHod: health(d.backupHod),
        })),
        employees: counts ?? { active: 0, noNumber: 0, verified: 0, optedOut: 0 },
      });
    }),
  );

  return router;
}
