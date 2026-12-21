// SLA clocks on a ticket. The clocks start when a department receives the ticket; the response
// clock stops at the first acknowledgement or public reply; the resolution clock pauses while the
// ticket waits for the requester (information requested, or resolved awaiting confirmation).
import { Category, Department } from '../models.js';
import { addBusinessMinutes, businessMinutesBetween, isValidHours } from './clock.js';
import { slaPolicy, targetsFor } from './policy.js';

/** Policy, working hours and category override that apply to this ticket now. */
export async function slaContext(ticket, policy) {
  const [currentPolicy, department, category] = await Promise.all([
    policy ?? slaPolicy(),
    ticket.department
      ? Department.findById(ticket.department._id ?? ticket.department)
          .select('businessHours')
          .lean()
      : null,
    ticket.category
      ? Category.findById(ticket.category._id ?? ticket.category)
          .select('sla')
          .lean()
      : null,
  ]);
  const own = department?.businessHours;
  return {
    policy: currentPolicy,
    hours: own && isValidHours(own) ? own : currentPolicy.defaultHours,
    category,
  };
}

/** Recalculates targets and due times from the start (after a priority or department change). */
export function recomputeDue(ticket, context) {
  const start = ticket.sla?.startedAt;
  if (!start) return;
  const { responseMinutes, resolutionMinutes } = targetsFor(
    { priority: ticket.priority, category: context.category },
    context.policy,
  );
  ticket.set('sla.responseMinutes', responseMinutes);
  ticket.set('sla.resolutionMinutes', resolutionMinutes);
  ticket.set('sla.responseDueAt', addBusinessMinutes(start, responseMinutes, context.hours));
  const paused = ticket.sla.pausedMinutes ?? 0;
  ticket.set(
    'sla.resolutionDueAt',
    addBusinessMinutes(start, resolutionMinutes + paused, context.hours),
  );
  const percent = context.policy.warnAtPercent ?? 80;
  const warnAt = addBusinessMinutes(
    start,
    Math.ceil((resolutionMinutes * percent) / 100) + paused,
    context.hours,
  );
  // A later due time (priority lowered, clock paused) earns a fresh warning.
  if (!ticket.sla.warnAt || warnAt > ticket.sla.warnAt) ticket.set('sla.warnedAt', undefined);
  ticket.set('sla.warnAt', warnAt);
}

/** Starts the clocks the first time a department receives the ticket. */
export function startClock(ticket, context, now) {
  if (!ticket.sla?.startedAt) ticket.set('sla.startedAt', now);
  recomputeDue(ticket, context);
}

export function markResponded(ticket, now) {
  if (ticket.sla?.startedAt && !ticket.sla.firstResponseAt) ticket.set('sla.firstResponseAt', now);
}

export function pauseClock(ticket, now) {
  if (ticket.sla?.startedAt && !ticket.sla.pausedAt) ticket.set('sla.pausedAt', now);
}

/** Resumes the resolution clock, moving its due time by the working time spent waiting. */
export function resumeClock(ticket, context, now) {
  if (!ticket.sla?.pausedAt) return;
  const waited = businessMinutesBetween(ticket.sla.pausedAt, now, context.hours);
  ticket.set('sla.pausedMinutes', (ticket.sla.pausedMinutes ?? 0) + waited);
  ticket.set('sla.pausedAt', undefined);
  recomputeDue(ticket, context);
}

const RUNNING = ['ASSIGNED', 'IN_PROGRESS'];

/** The clocks as shown on screen. */
export function slaView(ticket, now = new Date()) {
  const sla = ticket.sla;
  if (!sla?.startedAt) return null;
  const running = RUNNING.includes(ticket.status);
  return {
    startedAt: sla.startedAt,
    responseDueAt: sla.responseDueAt ?? null,
    resolutionDueAt: sla.resolutionDueAt ?? null,
    firstResponseAt: sla.firstResponseAt ?? null,
    paused: Boolean(sla.pausedAt) && !['CLOSED', 'CANCELLED'].includes(ticket.status),
    responseOverdue: running && !sla.firstResponseAt && sla.responseDueAt < now,
    resolutionOverdue: running && sla.resolutionDueAt < now,
    escalationLevel: sla.escalationLevel ?? 0,
  };
}

/** Mongo filter for running tickets past a target. */
export const overdueFilter = (now) => ({
  status: { $in: RUNNING },
  $or: [
    { 'sla.resolutionDueAt': { $lt: now } },
    { 'sla.firstResponseAt': { $exists: false }, 'sla.responseDueAt': { $lt: now } },
  ],
});
