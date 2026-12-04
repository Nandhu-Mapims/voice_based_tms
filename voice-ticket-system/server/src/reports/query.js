// Report filters and who may see what. Every report figure, the drill-down list and the export
// use the same filter, so the counts always reconcile with the tickets listed.
//
// Scope: an admin sees every department, but tickets in restricted categories (payroll, HR...)
// only for departments the admin also heads. A HoD sees the departments they head (primary or
// backup), restricted tickets included. Everyone else has no reports.
import mongoose from 'mongoose';
import { HttpError } from '../http.js';
import { OPEN_TICKET_STATUSES, TICKET_STATUSES } from '../models.js';
import { PRIORITIES } from '../routing/engine.js';
import { ledDepartments } from '../tickets/access.js';

const DAY = 24 * 60 * 60 * 1000;
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_RANGE_DAYS = 30;
export const TIME_ZONE = 'Asia/Kolkata';
export const SLA_FILTERS = ['MET', 'MISSED', 'RESPONSE_MISSED', 'RESOLUTION_MISSED', 'OVERDUE'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const oid = (value) => new mongoose.Types.ObjectId(String(value));
/** "2026-12-01" → that day's start in India time. */
const istDay = (value) => new Date(`${value}T00:00:00+05:30`);
/** The India-time calendar date of an instant. */
export const istDate = (date) =>
  new Date(date.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);

/** Which tickets the viewer may count. Throws 403 for anyone without reports. */
export async function reportScope(employee) {
  const led = [...(await ledDepartments(employee))].map(oid);
  if (employee.role === 'ADMIN')
    return {
      admin: true,
      led,
      filter: { $or: [{ restricted: { $ne: true } }, { department: { $in: led } }] },
    };
  if (led.length) return { admin: false, led, filter: { department: { $in: led } } };
  throw new HttpError(403, 'Reports are for heads of department and admins');
}

// When a clock stops: the resolution for resolved or closed tickets, the pause while waiting
// for the employee, the cancellation, or now for tickets still running.
const clockEnd = (now) => ({
  $cond: [
    { $in: ['$status', ['RESOLVED', 'CLOSED']] },
    { $ifNull: ['$resolvedAt', '$closedAt'] },
    { $ifNull: ['$sla.pausedAt', { $ifNull: ['$closedAt', now] }] },
  ],
});

/** Aggregation expressions for the SLA outcome of one ticket (false without targets). */
export function slaExpressions(now) {
  const end = clockEnd(now);
  const responseMissed = {
    $and: [
      { $ne: [{ $type: '$sla.responseDueAt' }, 'missing'] },
      {
        $gt: [
          {
            $ifNull: [
              '$sla.firstResponseAt',
              { $cond: [{ $eq: ['$status', 'CANCELLED'] }, null, end] },
            ],
          },
          '$sla.responseDueAt',
        ],
      },
    ],
  };
  const resolutionMissed = {
    $and: [
      { $ne: [{ $type: '$sla.resolutionDueAt' }, 'missing'] },
      { $ne: ['$status', 'CANCELLED'] },
      { $gt: [end, '$sla.resolutionDueAt'] },
    ],
  };
  const resolvedInTime = {
    $and: [
      { $in: ['$status', ['RESOLVED', 'CLOSED']] },
      { $ne: [{ $type: '$sla.resolutionDueAt' }, 'missing'] },
      { $not: [resolutionMissed] },
      { $not: [responseMissed] },
    ],
  };
  const overdue = {
    $and: [
      { $in: ['$status', OPEN_TICKET_STATUSES.filter((s) => s !== 'RESOLVED')] },
      { $eq: [{ $type: '$sla.pausedAt' }, 'missing'] },
      { $lt: ['$sla.resolutionDueAt', now] },
    ],
  };
  return { responseMissed, resolutionMissed, resolvedInTime, overdue };
}

const pickId = (value, name) => {
  if (value === undefined || value === '') return undefined;
  if (!mongoose.isValidObjectId(value)) throw new HttpError(400, `Unknown ${name}`);
  return oid(value);
};
const pickOne = (value, allowed, name) => {
  if (value === undefined || value === '') return undefined;
  if (!allowed.includes(value)) throw new HttpError(400, `Unknown ${name}`);
  return value;
};
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Reads the report filters from a query string.
 * @returns {{ from: Date, to: Date, fromDate: string, toDate: string, dimensions: object,
 *   applied: object }} `to` is exclusive (the day after toDate); `applied` echoes the filters.
 */
export function parseReportQuery(query, now = new Date()) {
  const toDate = query.to || istDate(now);
  const fromDate = query.from || istDate(new Date(istDay(toDate) - (DEFAULT_RANGE_DAYS - 1) * DAY));
  if (!DATE.test(fromDate) || !DATE.test(toDate) || Number.isNaN(istDay(fromDate).getTime()))
    throw new HttpError(400, 'Dates must be YYYY-MM-DD');
  const from = istDay(fromDate);
  const to = new Date(istDay(toDate).getTime() + DAY);
  if (to <= from) throw new HttpError(400, 'The end date is before the start date');
  if ((to - from) / DAY > MAX_RANGE_DAYS)
    throw new HttpError(400, `Choose at most ${MAX_RANGE_DAYS} days`);

  const statuses = query.status ? String(query.status).split(',') : [];
  if (!statuses.every((s) => s === 'OPEN' || TICKET_STATUSES.includes(s)))
    throw new HttpError(400, 'Unknown status');
  const location = typeof query.location === 'string' ? query.location.trim().slice(0, 100) : '';
  const number = typeof query.number === 'string' ? query.number.trim().slice(0, 40) : '';
  const dimensions = {
    department: pickId(query.department, 'department'),
    category: pickId(query.category, 'category'),
    hod: pickId(query.hod, 'HoD'),
    priority: pickOne(query.priority, PRIORITIES, 'priority'),
    source: pickOne(query.source, ['VOICE', 'TEXT'], 'source'),
    sla: pickOne(query.sla, SLA_FILTERS, 'SLA filter'),
    statuses: statuses.flatMap((s) => (s === 'OPEN' ? ['TRIAGE', ...OPEN_TICKET_STATUSES] : [s])),
    location,
    number,
  };
  return {
    from,
    to,
    fromDate,
    toDate,
    dimensions,
    applied: {
      from: fromDate,
      to: toDate,
      ...Object.fromEntries(
        Object.entries({
          department: query.department,
          category: query.category,
          hod: query.hod,
          priority: dimensions.priority,
          source: dimensions.source,
          sla: dimensions.sla,
          status: statuses.join(','),
          location,
          number,
        }).filter(([, v]) => v),
      ),
    },
  };
}

/**
 * The MongoDB filter for tickets matching the dimensions (not the dates), within the scope.
 * The SLA filter needs `now`, because "overdue" and "missed" depend on the time.
 */
export function dimensionFilter(scope, dimensions, now = new Date()) {
  const parts = [scope.filter];
  const d = dimensions;
  if (d.department) parts.push({ department: d.department });
  if (d.category) parts.push({ category: d.category });
  if (d.hod) parts.push({ hod: d.hod });
  if (d.priority) parts.push({ priority: d.priority });
  if (d.source) parts.push({ source: d.source });
  if (d.statuses.length) parts.push({ status: { $in: d.statuses } });
  if (d.location) parts.push({ location: { $regex: escapeRegex(d.location), $options: 'i' } });
  if (d.number) parts.push({ number: d.number });
  if (d.sla) {
    const sla = slaExpressions(now);
    const expr = {
      MET: sla.resolvedInTime,
      MISSED: { $or: [sla.responseMissed, sla.resolutionMissed] },
      RESPONSE_MISSED: sla.responseMissed,
      RESOLUTION_MISSED: sla.resolutionMissed,
      OVERDUE: sla.overdue,
    }[d.sla];
    parts.push({ $expr: expr });
  }
  return parts.length === 1 ? parts[0] : { $and: parts };
}

/** Tickets opened in the period, matching the filters: the report's main set. */
export const openedFilter = (scope, parsed, now) => ({
  $and: [
    dimensionFilter(scope, parsed.dimensions, now),
    { createdAt: { $gte: parsed.from, $lt: parsed.to } },
  ],
});
