// Report figures. Definitions (also shown on the Reports page):
// - opened: tickets created in the period; every rate and median below is over these tickets
// - closed: tickets closed or cancelled in the period (they may have been opened earlier)
// - backlog: tickets open now (triage included), whatever the period, with their age
// - first response / resolution: elapsed hours from the department receiving the ticket to its
//   first acknowledgement, reply or question / to its resolution (clock time, not working hours)
// - SLA missed: the response or resolution target was passed (waiting for the employee does not
//   count); met: resolved with both targets kept
// - reopen rate: reopened tickets out of those resolved at least once
// - transfer rate: tickets moved to another department by an accepted transfer
// - routing: assigned automatically, sent to triage, and automatic assignments an admin overrode
import { Category, Department, Employee, OPEN_TICKET_STATUSES, Ticket } from '../models.js';
import { dimensionFilter, openedFilter, slaExpressions, TIME_ZONE } from './query.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TOP = 10;
const AGE_BUCKETS = [
  { label: 'Under 1 day', max: 1 },
  { label: '1–3 days', max: 3 },
  { label: '3–7 days', max: 7 },
  { label: '7–30 days', max: 30 },
  { label: 'Over 30 days', max: Infinity },
];

const count = (expr) => ({ $sum: { $cond: [expr, 1, 0] } });
const hoursBetween = (start, end) => ({ $divide: [{ $subtract: [end, start] }, HOUR] });
const median = (input) => ({ $median: { input, method: 'approximate' } });
const round1 = (value) => (value == null ? null : Math.round(value * 10) / 10);
// Hours to the minute, so a quick response does not show as 0.
const roundHours = (value) => (value == null ? null : Math.round(value * 60) / 60);
const rate = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

async function names(model, ids, fields = 'name') {
  const docs = await model
    .find({ _id: { $in: ids.filter(Boolean) } })
    .select(fields)
    .lean();
  return new Map(docs.map((d) => [String(d._id), d]));
}

/** All report figures for the parsed filters, within the viewer's scope. */
export async function ticketReport(scope, parsed, now = new Date()) {
  const sla = slaExpressions(now);
  const opened = openedFilter(scope, parsed, now);
  const transferred = {
    $gt: [
      {
        $size: {
          $filter: {
            input: { $ifNull: ['$events', []] },
            cond: { $eq: ['$$this.action', 'TRANSFER_ACCEPTED'] },
          },
        },
      },
      0,
    ],
  };
  const resolved = { $in: ['$status', ['RESOLVED', 'CLOSED']] };

  const [facets] = await Ticket.aggregate([
    { $match: opened },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              opened: { $sum: 1 },
              withTargets: count({ $ne: [{ $type: '$sla.resolutionDueAt' }, 'missing'] }),
              responseMissed: count(sla.responseMissed),
              resolutionMissed: count(sla.resolutionMissed),
              anyMissed: count({ $or: [sla.responseMissed, sla.resolutionMissed] }),
              met: count(sla.resolvedInTime),
              overdue: count(sla.overdue),
              everResolved: count({
                $or: [{ $ne: [{ $type: '$resolvedAt' }, 'missing'] }, { $gt: ['$reopenCount', 0] }],
              }),
              reopened: count({ $gt: ['$reopenCount', 0] }),
              transferred: count(transferred),
              auto: count({ $eq: ['$routing', 'AUTO'] }),
              employee: count({ $eq: ['$routing', 'EMPLOYEE'] }),
              triage: count({ $eq: ['$routing', 'TRIAGE'] }),
              overridden: count({ $eq: ['$routingDetail.overridden', true] }),
              voice: count({ $eq: ['$source', 'VOICE'] }),
              firstResponseHours: median({
                $cond: [
                  {
                    $and: [
                      { $ne: [{ $type: '$sla.firstResponseAt' }, 'missing'] },
                      { $ne: [{ $type: '$sla.startedAt' }, 'missing'] },
                    ],
                  },
                  hoursBetween('$sla.startedAt', '$sla.firstResponseAt'),
                  null,
                ],
              }),
              resolutionHours: median({
                $cond: [
                  {
                    $and: [
                      resolved,
                      { $ne: [{ $type: '$resolvedAt' }, 'missing'] },
                      { $ne: [{ $type: '$sla.startedAt' }, 'missing'] },
                    ],
                  },
                  hoursBetween('$sla.startedAt', '$resolvedAt'),
                  null,
                ],
              }),
            },
          },
        ],
        byDay: [
          {
            $group: {
              _id: {
                $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TIME_ZONE },
              },
              n: { $sum: 1 },
            },
          },
        ],
        byDepartment: [
          {
            $group: {
              _id: '$department',
              opened: { $sum: 1 },
              open: count({ $in: ['$status', ['TRIAGE', ...OPEN_TICKET_STATUSES]] }),
              missed: count({ $or: [sla.responseMissed, sla.resolutionMissed] }),
              resolutionHours: median({
                $cond: [
                  { $and: [resolved, { $ne: [{ $type: '$sla.startedAt' }, 'missing'] }] },
                  hoursBetween('$sla.startedAt', '$resolvedAt'),
                  null,
                ],
              }),
            },
          },
          { $sort: { opened: -1 } },
        ],
        byCategory: [
          { $group: { _id: '$category', n: { $sum: 1 } } },
          { $sort: { n: -1 } },
          { $limit: TOP },
        ],
        byPriority: [{ $group: { _id: '$priority', n: { $sum: 1 } } }],
        byStatus: [{ $group: { _id: '$status', n: { $sum: 1 } } }],
      },
    },
  ]);

  // Closed in the period and the backlog now, with the same dimension filters.
  const dimensions = dimensionFilter(scope, parsed.dimensions, now);
  const [closedByDay, backlog] = await Promise.all([
    Ticket.aggregate([
      { $match: { $and: [dimensions, { closedAt: { $gte: parsed.from, $lt: parsed.to } }] } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$closedAt', timezone: TIME_ZONE } },
          n: { $sum: 1 },
        },
      },
    ]),
    Ticket.aggregate([
      {
        $match: { $and: [dimensions, { status: { $in: ['TRIAGE', ...OPEN_TICKET_STATUSES] } }] },
      },
      {
        $group: {
          _id: null,
          n: { $sum: 1 },
          triage: count({ $eq: ['$status', 'TRIAGE'] }),
          overdue: count(sla.overdue),
          ages: { $push: { $divide: [{ $subtract: [now, '$createdAt'] }, DAY] } },
        },
      },
    ]),
  ]);

  const t = facets.totals[0] ?? { opened: 0 };
  const departments = await names(
    Department,
    facets.byDepartment.map((row) => row._id),
  );
  const categories = await names(
    Category,
    facets.byCategory.map((row) => row._id),
    'name code',
  );
  const ages = (backlog[0]?.ages ?? []).sort((a, b) => a - b);
  const closedTotal = closedByDay.reduce((sum, row) => sum + row.n, 0);

  // One row per day of the period, so a chart has no gaps.
  const openedByDay = new Map(facets.byDay.map((row) => [row._id, row.n]));
  const closedMap = new Map(closedByDay.map((row) => [row._id, row.n]));
  const days = [];
  for (let at = parsed.from.getTime(); at < parsed.to.getTime(); at += DAY) {
    const day = new Date(at + 330 * 60 * 1000).toISOString().slice(0, 10);
    days.push({ day, opened: openedByDay.get(day) ?? 0, closed: closedMap.get(day) ?? 0 });
  }

  return {
    filters: parsed.applied,
    generatedAt: now,
    scope: { admin: scope.admin, departments: scope.departments.length },
    totals: {
      opened: t.opened,
      closed: closedTotal,
      voice: t.voice ?? 0,
      firstResponseHours: roundHours(t.firstResponseHours),
      resolutionHours: roundHours(t.resolutionHours),
      sla: {
        withTargets: t.withTargets ?? 0,
        met: t.met ?? 0,
        missed: t.anyMissed ?? 0,
        responseMissed: t.responseMissed ?? 0,
        resolutionMissed: t.resolutionMissed ?? 0,
        overdue: t.overdue ?? 0,
        missedRate: rate(t.anyMissed ?? 0, t.withTargets ?? 0),
      },
      reopen: {
        reopened: t.reopened ?? 0,
        resolved: t.everResolved ?? 0,
        rate: rate(t.reopened ?? 0, t.everResolved ?? 0),
      },
      transfer: { transferred: t.transferred ?? 0, rate: rate(t.transferred ?? 0, t.opened) },
      routing: {
        auto: t.auto ?? 0,
        employee: t.employee ?? 0,
        triage: t.triage ?? 0,
        overridden: t.overridden ?? 0,
        // Moved after going straight to a department, by the rules or by the employee's choice.
        overrideRate: rate(t.overridden ?? 0, (t.auto ?? 0) + (t.employee ?? 0)),
      },
    },
    backlog: {
      open: backlog[0]?.n ?? 0,
      triage: backlog[0]?.triage ?? 0,
      overdue: backlog[0]?.overdue ?? 0,
      medianAgeDays: ages.length ? round1(ages[Math.floor((ages.length - 1) / 2)]) : null,
      ages: AGE_BUCKETS.map((bucket, i) => ({
        label: bucket.label,
        n: ages.filter((a) => a >= (AGE_BUCKETS[i - 1]?.max ?? 0) && a < bucket.max).length,
      })),
    },
    days,
    byDepartment: facets.byDepartment.map((row) => ({
      department: row._id
        ? (departments.get(String(row._id)) ?? { _id: row._id, name: '—' })
        : null,
      opened: row.opened,
      open: row.open,
      missed: row.missed,
      resolutionHours: roundHours(row.resolutionHours),
    })),
    topCategories: facets.byCategory.map((row) => ({
      category: row._id ? (categories.get(String(row._id)) ?? { _id: row._id, name: '—' }) : null,
      n: row.n,
    })),
    byPriority: Object.fromEntries(facets.byPriority.map((row) => [row._id, row.n])),
    byStatus: Object.fromEntries(facets.byStatus.map((row) => [row._id, row.n])),
  };
}

export const EXPORT_LIMIT = 5000;
export const LIST_LIMIT = 100;

const EXPORT_FIELDS =
  'number createdAt department category priority status source location assignee routing routingDetail.overridden sla resolvedAt closedAt reopenCount events.action restricted';

/** The tickets behind the figures (opened in the period), newest first. */
export async function reportTickets(scope, parsed, now, { limit, skip = 0 }) {
  const filter = openedFilter(scope, parsed, now);
  const [total, tickets] = await Promise.all([
    Ticket.countDocuments(filter),
    Ticket.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .select(EXPORT_FIELDS)
      .populate('department', 'name')
      .populate('category', 'name code')
      .lean(),
  ]);
  const people = await names(
    Employee,
    tickets.map((t) => t.assignee),
    'name employeeId',
  );
  const end = (t) =>
    ['RESOLVED', 'CLOSED'].includes(t.status)
      ? (t.resolvedAt ?? t.closedAt)
      : (t.sla?.pausedAt ?? t.closedAt ?? now);
  const rows = tickets.map((t) => {
    const responseMissed =
      t.sla?.responseDueAt &&
      (t.sla.firstResponseAt ?? (t.status === 'CANCELLED' ? null : end(t))) > t.sla.responseDueAt;
    const resolutionMissed =
      t.sla?.resolutionDueAt && t.status !== 'CANCELLED' && end(t) > t.sla.resolutionDueAt;
    return {
      _id: t._id,
      number: t.number,
      createdAt: t.createdAt,
      department: t.department?.name ?? null,
      category: t.category?.name ?? null,
      priority: t.priority,
      status: t.status,
      source: t.source,
      location: t.location ?? null,
      assignee: people.get(String(t.assignee))?.name ?? null,
      routing: t.routing,
      overridden: Boolean(t.routingDetail?.overridden),
      responseDueAt: t.sla?.responseDueAt ?? null,
      firstResponseAt: t.sla?.firstResponseAt ?? null,
      resolutionDueAt: t.sla?.resolutionDueAt ?? null,
      resolvedAt: t.resolvedAt ?? null,
      closedAt: t.closedAt ?? null,
      responseMissed: Boolean(responseMissed),
      resolutionMissed: Boolean(resolutionMissed),
      reopenCount: t.reopenCount ?? 0,
      transferred: (t.events ?? []).some((e) => e.action === 'TRANSFER_ACCEPTED'),
      restricted: Boolean(t.restricted),
    };
  });
  return { total, rows };
}
