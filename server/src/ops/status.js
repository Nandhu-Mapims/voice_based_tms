// Queue health for operations: the notification outbox, the WhatsApp send queue and the worker's
// heartbeat. The worker logs an `alert: 'queue'` error line when something is stuck, the admin
// Settings page shows the same figures, and `npm run ops-status` prints them on the server.
import { Notification, Setting, Ticket } from '../models.js';

const MINUTE = 60 * 1000;
export const QUEUE_LIMITS = Object.freeze({
  // The API dispatches straight after a save and the worker sweeps every 15 s.
  outboxMinutes: 5,
  // Due WhatsApp messages are sent within 15 s unless WATI is paused (10 min) or the worker stopped.
  whatsappOverdueMinutes: 15,
  // The worker writes a heartbeat every 15 s.
  workerStaleMinutes: 3,
});
const HEARTBEAT_ID = 'worker.status';

/** The worker's last word: when, and how each job went. */
export function recordHeartbeat(jobs, now = new Date()) {
  return Setting.updateOne(
    { _id: HEARTBEAT_ID },
    { $set: { value: { at: now, jobs } } },
    { upsert: true },
  );
}

const olderThan = (minutes, now) => new Date(now.getTime() - minutes * MINUTE);

export async function queueStatus(now = new Date()) {
  const outboxCut = olderThan(QUEUE_LIMITS.outboxMinutes, now);
  const pending = (field, extra = {}) => ({
    [field]: { $elemMatch: { outbox: 'PENDING', ...extra } },
  });
  const overdue = {
    channel: 'WHATSAPP',
    status: 'PENDING',
    nextAttemptAt: { $lt: olderThan(QUEUE_LIMITS.whatsappOverdueMinutes, now) },
  };
  const [outboxPending, outboxStuck, whatsappDue, whatsappOverdue, oldestOverdue, failedDay, beat] =
    await Promise.all([
      Ticket.countDocuments({ $or: [pending('events'), pending('messages')] }),
      Ticket.countDocuments({
        $or: [
          pending('events', { at: { $lt: outboxCut } }),
          pending('messages', { at: { $lt: outboxCut } }),
        ],
      }),
      Notification.countDocuments({ channel: 'WHATSAPP', status: { $in: ['PENDING', 'SENDING'] } }),
      Notification.countDocuments(overdue),
      Notification.findOne(overdue).sort({ nextAttemptAt: 1 }).select('nextAttemptAt').lean(),
      Notification.countDocuments({
        channel: 'WHATSAPP',
        status: 'FAILED',
        failedAt: { $gte: olderThan(24 * 60, now) },
      }),
      Setting.findById(HEARTBEAT_ID).lean(),
    ]);

  const lastSeen = beat?.value?.at ? new Date(beat.value.at) : null;
  const problems = [];
  if (!lastSeen || lastSeen < olderThan(QUEUE_LIMITS.workerStaleMinutes, now))
    problems.push({
      code: 'WORKER_STOPPED',
      text: lastSeen
        ? `The worker has not reported since ${lastSeen.toISOString()}`
        : 'The worker has never reported',
    });
  if (outboxStuck)
    problems.push({
      code: 'OUTBOX_STUCK',
      text: `${outboxStuck} ticket(s) have alerts waiting more than ${QUEUE_LIMITS.outboxMinutes} minutes`,
    });
  if (whatsappOverdue)
    problems.push({
      code: 'WHATSAPP_BACKLOG',
      text: `${whatsappOverdue} WhatsApp message(s) overdue by more than ${QUEUE_LIMITS.whatsappOverdueMinutes} minutes`,
    });
  for (const [name, job] of Object.entries(beat?.value?.jobs ?? {}))
    if (job.lastError && (!job.lastOk || new Date(job.lastError) > new Date(job.lastOk)))
      problems.push({ code: 'JOB_FAILING', text: `The ${name} job failed at its last run` });

  return {
    at: now,
    ok: problems.length === 0,
    problems,
    limits: QUEUE_LIMITS,
    outbox: { pendingTickets: outboxPending, stuckTickets: outboxStuck },
    whatsapp: {
      dueOrSending: whatsappDue,
      overdue: whatsappOverdue,
      oldestOverdueSince: oldestOverdue?.nextAttemptAt ?? null,
      failedLast24h: failedDay,
    },
    worker: { lastSeen, jobs: beat?.value?.jobs ?? {} },
  };
}
