// Reports for heads of department and admins, the ticket export, and the admin audit report.
// The viewer's scope is applied to every figure, list and export (see reports/query.js).
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { recordAudit } from '../audit.js';
import { requireRole } from '../auth.js';
import { HttpError, wrap } from '../http.js';
import { AuditEvent, Category, Department } from '../models.js';
import { TICKET_COLUMNS, toCsv, toXlsx } from '../reports/export.js';
import { EXPORT_LIMIT, LIST_LIMIT, reportTickets, ticketReport } from '../reports/metrics.js';
import { istDate, parseReportQuery, reportScope } from '../reports/query.js';
import { employeeRatings, ratingReport } from '../reports/ratings.js';

const DAY = 24 * 60 * 60 * 1000;
const AUDIT_LIST_LIMIT = 200;
const AUDIT_EXPORT_LIMIT = 10000;
const FORMATS = {
  csv: { type: 'text/csv; charset=utf-8', extension: 'csv' },
  xlsx: {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
  },
};

function formatOf(value) {
  const format = FORMATS[value ?? 'csv'];
  if (!format) throw new HttpError(400, 'Format must be csv or xlsx');
  return { name: value ?? 'csv', ...format };
}

function sendFile(res, format, baseName, body) {
  res.setHeader('Content-Type', format.type);
  res.setHeader('Content-Disposition', `attachment; filename="${baseName}.${format.extension}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(body);
}

// Audit values that are personal contact details are masked in a file that may travel.
const MASKED_FIELDS = new Set(['phone', 'email']);
const mask = (value) =>
  value == null || value === '' ? value : `${String(value).slice(0, 3)}…${String(value).slice(-2)}`;
function maskedChanges(changes) {
  if (!changes || typeof changes !== 'object') return changes;
  return Object.fromEntries(
    Object.entries(changes).map(([field, change]) =>
      MASKED_FIELDS.has(field) && change && typeof change === 'object'
        ? [field, { from: mask(change.from), to: mask(change.to) }]
        : [field, change],
    ),
  );
}

function auditFilter(query, now) {
  const filter = {};
  const to = query.to ? new Date(`${query.to}T00:00:00+05:30`).getTime() + DAY : now.getTime();
  const from = query.from ? new Date(`${query.from}T00:00:00+05:30`).getTime() : to - 30 * DAY;
  if (Number.isNaN(from) || Number.isNaN(to) || from >= to)
    throw new HttpError(400, 'Dates must be YYYY-MM-DD, the start before the end');
  filter.at = { $gte: new Date(from), $lt: new Date(to) };
  if (query.action) filter.action = String(query.action).slice(0, 60);
  if (query.entity) filter.entity = String(query.entity).slice(0, 60);
  if (query.actor) {
    if (!mongoose.isValidObjectId(query.actor)) throw new HttpError(400, 'Unknown actor');
    filter.actor = new mongoose.Types.ObjectId(String(query.actor));
  }
  return filter;
}

export function reportRoutes({ requireAuth }) {
  const router = express.Router();
  // Exports are heavier than page views: a few per person per ten minutes.
  const exportLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `employee:${req.employee.id}`,
    handler: (_req, res) =>
      res.status(429).json({ error: 'Too many exports in a short time. Try again shortly.' }),
  });

  router.use('/reports', requireAuth);

  // The stars employees gave on tickets this person resolved (their own Account page). Anyone
  // signed in; someone who never resolved a ticket gets a count of 0.
  router.get(
    '/me/ratings',
    requireAuth,
    wrap(async (req, res) => {
      res.json(await employeeRatings(req.employee._id));
    }),
  );

  // What the filters can offer this viewer: their departments and those departments' categories.
  router.get(
    '/reports/options',
    wrap(async (req, res) => {
      const scope = await reportScope(req.employee);
      const departmentFilter = scope.admin
        ? { receivesTickets: true }
        : { _id: { $in: scope.departments } };
      const departments = await Department.find(departmentFilter)
        .select('name code active')
        .sort({ name: 1 })
        .lean();
      const categories = await Category.find({
        department: { $in: departments.map((d) => d._id) },
        // An admin who does not work in the department does not see restricted categories.
        ...(scope.admin && {
          $or: [{ restricted: { $ne: true } }, { department: { $in: scope.departments } }],
        }),
      })
        .select('name code department active')
        .sort({ name: 1 })
        .lean();
      res.json({
        admin: scope.admin,
        departments: departments.map(({ _id, name, code, active }) => ({
          _id,
          name,
          code,
          active,
        })),
        categories,
        exportLimit: EXPORT_LIMIT,
      });
    }),
  );

  router.get(
    '/reports/summary',
    wrap(async (req, res) => {
      const scope = await reportScope(req.employee);
      const now = new Date();
      const parsed = parseReportQuery(req.query, now);
      const [report, ratings] = await Promise.all([
        ticketReport(scope, parsed, now),
        ratingReport(scope, parsed, now),
      ]);
      res.json({ ...report, ratings });
    }),
  );

  // The tickets behind the figures: opened in the period with the same filters.
  router.get(
    '/reports/tickets',
    wrap(async (req, res) => {
      const scope = await reportScope(req.employee);
      const now = new Date();
      const page = Math.max(1, Math.min(1000, Number.parseInt(req.query.page, 10) || 1));
      const { total, rows } = await reportTickets(scope, parseReportQuery(req.query, now), now, {
        limit: LIST_LIMIT,
        skip: (page - 1) * LIST_LIMIT,
      });
      res.json({ total, page, pageSize: LIST_LIMIT, rows });
    }),
  );

  router.get(
    '/reports/export',
    exportLimit,
    wrap(async (req, res) => {
      const scope = await reportScope(req.employee);
      const format = formatOf(req.query.format);
      const now = new Date();
      const parsed = parseReportQuery(req.query, now);
      const { total, rows } = await reportTickets(scope, parsed, now, { limit: EXPORT_LIMIT + 1 });
      if (total > EXPORT_LIMIT)
        throw new HttpError(
          400,
          `${total} tickets match; an export holds at most ${EXPORT_LIMIT}. Narrow the dates or filters.`,
        );
      await recordAudit({
        actor: req.employee._id,
        action: 'REPORT_EXPORTED',
        entity: 'Report',
        changes: {
          filters: { to: parsed.applied },
          rows: { to: rows.length },
          format: { to: format.name },
        },
      });
      const body =
        format.name === 'xlsx' ? await toXlsx(TICKET_COLUMNS, rows) : toCsv(TICKET_COLUMNS, rows);
      sendFile(res, format, `tickets-${parsed.fromDate}-to-${parsed.toDate}`, body);
    }),
  );

  // ---- Admin: audit report ----
  router.use('/audit-report', requireAuth, requireRole('ADMIN'));

  router.get(
    '/audit-report',
    wrap(async (req, res) => {
      const filter = auditFilter(req.query, new Date());
      const [total, events, actions] = await Promise.all([
        AuditEvent.countDocuments(filter),
        AuditEvent.find(filter)
          .sort({ at: -1 })
          .limit(AUDIT_LIST_LIMIT)
          .populate('actor', 'employeeId name')
          .lean(),
        AuditEvent.distinct('action'),
      ]);
      res.json({ total, limit: AUDIT_LIST_LIMIT, events, actions: actions.sort() });
    }),
  );

  router.get(
    '/audit-report/export',
    exportLimit,
    wrap(async (req, res) => {
      const format = formatOf(req.query.format);
      const now = new Date();
      const filter = auditFilter(req.query, now);
      const total = await AuditEvent.countDocuments(filter);
      if (total > AUDIT_EXPORT_LIMIT)
        throw new HttpError(
          400,
          `${total} audit events match; an export holds at most ${AUDIT_EXPORT_LIMIT}. Narrow the filters.`,
        );
      const events = await AuditEvent.find(filter)
        .sort({ at: -1 })
        .populate('actor', 'employeeId name')
        .lean();
      await recordAudit({
        actor: req.employee._id,
        action: 'AUDIT_EXPORTED',
        entity: 'AuditEvent',
        changes: {
          filters: { to: { ...req.query, format: undefined } },
          rows: { to: events.length },
        },
      });
      const columns = [
        ['When', (e) => e.at, Date],
        ['Who', (e) => (e.actor ? `${e.actor.name} (${e.actor.employeeId})` : 'system')],
        ['Action', (e) => e.action],
        ['Record', (e) => e.entity],
        ['Record id', (e) => (e.entityId ? String(e.entityId) : '')],
        ['Changes', (e) => (e.changes ? JSON.stringify(maskedChanges(e.changes)) : '')],
        ['Reason', (e) => e.reason ?? ''],
      ];
      const body =
        format.name === 'xlsx' ? await toXlsx(columns, events, 'Audit') : toCsv(columns, events);
      sendFile(
        res,
        format,
        `audit-${istDate(filter.at.$gte)}-to-${istDate(new Date(filter.at.$lt - 1))}`,
        body,
      );
    }),
  );

  return router;
}
