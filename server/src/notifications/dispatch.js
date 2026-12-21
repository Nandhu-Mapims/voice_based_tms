// Turns the ticket outbox into notifications. Runs right after a ticket is saved (best effort, in
// the API) and every few seconds in the worker, so an alert is never lost if the API stops
// between saving the ticket and writing the notification. Writing a notification twice is
// harmless: each has a unique dedupe key.
import mongoose from 'mongoose';
import { Department, Employee, Notification, Ticket } from '../models.js';
import { staffIds } from '../routing/staff.js';
import { alertsFor, WHATSAPP_ONLY } from './rules.js';
import { notificationSettings, whatsappConfigured } from './settings.js';

const BATCH = 50;
const str = (value) => (value == null ? undefined : String(value._id ?? value));

/** The outbox records of a ticket that still wait, with their position. */
function pendingRecords(ticket) {
  return [
    ...(ticket.events ?? []).flatMap((event, index) =>
      event.outbox === 'PENDING'
        ? [
            {
              type: 'event',
              path: `events.${index}`,
              key: `e${index}`,
              ...event,
              by: str(event.by),
            },
          ]
        : [],
    ),
    ...(ticket.messages ?? []).flatMap((message, index) =>
      message.outbox === 'PENDING'
        ? [
            {
              type: 'message',
              path: `messages.${index}`,
              key: `m${message._id}`,
              kind: message.kind,
              by: str(message.by),
            },
          ]
        : [],
    ),
  ];
}

// Records whose alerts may go to the whole department's staff.
const STAFF_EVENTS = new Set([
  'CREATED',
  'ROUTED',
  'TRANSFER_ACCEPTED',
  'REOPENED',
  'CLOSED',
  'AUTO_CLOSED',
  'CANCELLED',
  'SLA_WARNING',
  'ESCALATED',
]);

async function peopleFor(ticket, records, settings) {
  const needs = (action) => records.some((r) => r.action === action);
  const contacts = settings.escalationContacts ?? [];
  const [admins, department, staff, transferStaff] = await Promise.all([
    records.some((r) => r.action === 'ESCALATED' && r.to === '2')
      ? Employee.find(
          contacts.length
            ? { _id: { $in: contacts }, active: true }
            : { role: 'ADMIN', active: true },
        )
          .select('_id')
          .lean()
      : [],
    ticket.department ? Department.findById(ticket.department).select('name').lean() : null,
    ticket.department && records.some((r) => STAFF_EVENTS.has(r.action) || r.kind === 'INFO')
      ? staffIds(ticket.department)
      : [],
    needs('TRANSFER_REQUESTED') && ticket.transfer?.toDepartment
      ? staffIds(ticket.transfer.toDepartment)
      : [],
  ]);
  return {
    admins: admins.map((a) => String(a._id)),
    staff,
    transferStaff,
    transferRequestedBy: str(ticket.transfer?.requestedBy),
    departmentName: department?.name ?? '',
  };
}

function whatsappRow(base, employee, template) {
  const skip = (error) => ({ ...base, status: 'SKIPPED', template, error });
  if (employee.whatsappOptOut) return skip('OPTED_OUT');
  if (!employee.phone) return skip('NO_NUMBER');
  if (!employee.phoneVerified) return skip('NUMBER_NOT_VERIFIED');
  return {
    ...base,
    status: 'PENDING',
    template,
    // WATI's examples use the number with country code and no "+".
    to: employee.phone.replace(/^\+/, ''),
    nextAttemptAt: new Date(),
  };
}

/** Writes the notifications for one ticket's waiting outbox records, then marks them done. */
export async function dispatchTicket(ticketId, { config }) {
  const ticket = await Ticket.findById(ticketId)
    .select('number requester assignee department transfer restricted events messages')
    .lean();
  if (!ticket) return 0;
  const records = pendingRecords(ticket);
  if (!records.length) return 0;

  const settings = await notificationSettings();
  const people = await peopleFor(ticket, records, settings);
  const whatsapp = settings.whatsappEnabled && whatsappConfigured(config);
  const planned = records.map((record) => ({
    record,
    alerts: alertsFor(
      record,
      { requester: str(ticket.requester), assignee: str(ticket.assignee) },
      people,
    ),
  }));
  const recipientIds = [...new Set(planned.flatMap((p) => p.alerts.map((a) => a.recipient)))];
  const employees = new Map(
    (
      await Employee.find({ _id: { $in: recipientIds }, active: true })
        .select('phone phoneVerified whatsappOptOut')
        .lean()
    ).map((e) => [String(e._id), e]),
  );

  const rows = [];
  for (const { record, alerts } of planned) {
    for (const { kind, recipient, appOnly } of alerts) {
      const employee = employees.get(recipient);
      if (!employee) continue; // left, or unknown
      const base = {
        kind,
        recipient: employee._id,
        ticket: ticket._id,
        ticketNumber: ticket.number,
        // A restricted ticket's department (e.g. HR) is itself sensitive outside the app.
        department: ticket.restricted ? '' : people.departmentName,
      };
      const key = `${ticket._id}:${record.key}:${kind}:${recipient}`;
      if (!WHATSAPP_ONLY.has(kind))
        rows.push({ ...base, dedupeKey: `${key}:IN_APP`, channel: 'IN_APP', status: 'DELIVERED' });
      const template = settings.templates[kind];
      if (whatsapp && template && !appOnly)
        rows.push({
          ...whatsappRow(base, employee, template),
          dedupeKey: `${key}:WHATSAPP`,
          channel: 'WHATSAPP',
        });
    }
  }

  if (rows.length) {
    try {
      await Notification.insertMany(rows, { ordered: false });
    } catch (error) {
      // Rows written by an earlier or parallel run are kept as they are.
      const duplicatesOnly = (error.writeErrors ?? []).every(
        (e) => (e.code ?? e.err?.code) === 11000,
      );
      if (!(error.code === 11000 || (error.writeErrors && duplicatesOnly))) throw error;
    }
  }
  // Only records still waiting are marked, so a parallel run cannot undo anything.
  await Promise.all(
    records.map((record) =>
      Ticket.updateOne(
        { _id: ticket._id, [`${record.path}.outbox`]: 'PENDING' },
        { $set: { [`${record.path}.outbox`]: 'DONE' } },
      ),
    ),
  );
  return rows.length;
}

/** Worker: dispatches every ticket with waiting outbox records. */
export async function dispatchPending({ config, limit = BATCH }) {
  const tickets = await Ticket.find({
    $or: [{ 'events.outbox': 'PENDING' }, { 'messages.outbox': 'PENDING' }],
  })
    .select('_id')
    .limit(limit)
    .lean();
  let written = 0;
  for (const { _id } of tickets) written += await dispatchTicket(_id, { config });
  return { tickets: tickets.length, written };
}

/** In the API: dispatch soon after a ticket save, without making the request wait for it. */
export function dispatchSoon(ticketId, { config, logger }) {
  if (!mongoose.isValidObjectId(ticketId)) return;
  setImmediate(() =>
    dispatchTicket(ticketId, { config }).catch((err) =>
      logger?.error(
        { err, alert: 'notifications' },
        'Notification dispatch failed; the worker retries',
      ),
    ),
  );
}
