// Timed SLA work, run by the worker every minute:
// - a running ticket that missed its response target is escalated to level 1 (the department's
//   staff are alerted); one that missed its resolution target to level 2 (also administrators)
// - a resolved ticket the requester has not answered closes by itself, but only once management
//   has set the number of days in the SLA policy (off by default)
// - a running ticket is flagged once when most of its resolution time has gone (SLA_WARNING)
// Each change is an event on the ticket; the notification outbox alerts the people concerned.
import { Ticket } from '../models.js';
import { slaPolicy } from './policy.js';

const RUNNING = ['ASSIGNED', 'IN_PROGRESS'];
const DAY = 24 * 60 * 60 * 1000;
const BATCH = 200;

const LEVELS = [
  {
    level: 1,
    filter: (now) => ({
      status: { $in: RUNNING },
      'sla.firstResponseAt': { $exists: false },
      'sla.responseDueAt': { $lt: now },
      'sla.escalationLevel': { $not: { $gte: 1 } },
    }),
    note: "Response target missed: escalated to the department's staff",
  },
  {
    level: 2,
    filter: (now) => ({
      status: { $in: RUNNING },
      'sla.resolutionDueAt': { $lt: now },
      'sla.escalationLevel': { $not: { $gte: 2 } },
    }),
    note: 'Resolution target missed: escalated to administrators',
  },
];

/** Saves one ticket; someone acting on it at the same moment wins and the next sweep retries. */
async function saveQuietly(ticket) {
  try {
    await ticket.save();
    return true;
  } catch (error) {
    if (error.name === 'VersionError') return false;
    throw error;
  }
}

export async function escalateOverdue(now = new Date()) {
  let escalated = 0;
  // Level 2 first, so a ticket that missed both targets at once is recorded at its real level.
  for (const { level, filter, note } of [...LEVELS].reverse()) {
    const tickets = await Ticket.find(filter(now)).limit(BATCH);
    for (const ticket of tickets) {
      const from = ticket.sla.escalationLevel ?? 0;
      ticket.set('sla.escalationLevel', level);
      ticket.set('sla.escalatedAt', now);
      ticket.events.push({
        at: now,
        action: 'ESCALATED',
        from: String(from),
        to: String(level),
        note,
        internal: true,
      });
      if (await saveQuietly(ticket)) escalated += 1;
    }
  }
  return escalated;
}

/** Warns the department once when most of the resolution time has gone. */
export async function warnNearDue(now = new Date()) {
  const tickets = await Ticket.find({
    status: { $in: RUNNING },
    'sla.warnAt': { $lte: now },
    'sla.resolutionDueAt': { $gt: now },
    'sla.warnedAt': { $exists: false },
  }).limit(BATCH);
  let warned = 0;
  for (const ticket of tickets) {
    ticket.set('sla.warnedAt', now);
    ticket.events.push({
      at: now,
      action: 'SLA_WARNING',
      note: 'The resolution target is near',
      internal: true,
    });
    if (await saveQuietly(ticket)) warned += 1;
  }
  return warned;
}

export async function autoCloseResolved(now = new Date(), policy) {
  const days = (policy ?? (await slaPolicy())).autoCloseResolvedAfterDays;
  if (!days) return 0;
  const tickets = await Ticket.find({
    status: 'RESOLVED',
    resolvedAt: { $lt: new Date(now.getTime() - days * DAY) },
  }).limit(BATCH);
  let closed = 0;
  for (const ticket of tickets) {
    ticket.status = 'CLOSED';
    ticket.closedAt = now;
    ticket.events.push({
      at: now,
      action: 'AUTO_CLOSED',
      from: 'RESOLVED',
      to: 'CLOSED',
      note: `Closed automatically: no reply within ${days} days of the resolution`,
    });
    if (await saveQuietly(ticket)) closed += 1;
  }
  return closed;
}

/** One pass of every timed SLA job. */
export async function runSlaSweep({ now = new Date(), logger } = {}) {
  const policy = await slaPolicy();
  const warned = await warnNearDue(now);
  const escalated = await escalateOverdue(now);
  const autoClosed = await autoCloseResolved(now, policy);
  if (warned || escalated || autoClosed)
    logger?.info({ warned, escalated, autoClosed }, 'SLA sweep');
  return { warned, escalated, autoClosed };
}
