// Who is alerted about what. Pure: the dispatcher resolves the people, this decides.
// Messages carry only the ticket number, the department and what happened, never the issue text,
// so nothing sensitive (HR details, patient identifiers) reaches WhatsApp.

/** Alert kinds, in the order the admin Notifications page lists their WhatsApp templates. */
export const NOTIFICATION_KINDS = [
  'RECEIPT', // the requester's submission receipt (WhatsApp only: the screen already shows it)
  'ASSIGNED', // a ticket reached your department and waits for someone to pick it up
  'SENT_TO_DEPARTMENT', // the requester's ticket went to (or was moved to) a department
  'TRANSFER_REQUESTED', // another department asks yours to take a ticket
  'TRANSFER_DECLINED',
  'INFO_REQUESTED', // the department asked the requester a question
  'INFO_ADDED', // the requester answered or added information
  'REPLY', // the department wrote to the requester
  'WORK_STARTED',
  'RESOLVED', // please confirm or reopen
  'REOPENED',
  'CLOSED',
  'CANCELLED',
  'SLA_WARNING', // the resolution target is near
  'ESCALATED', // a target was missed
];

/** Kinds that only make sense on WhatsApp. */
export const WHATSAPP_ONLY = new Set(['RECEIPT']);
/** Kinds that no longer exist (HoD delegation); a template saved for one is dropped. */
export const RETIRED_KINDS = new Set(['DELEGATED']);

// Ticket events and message kinds that alert someone; the model marks them for the outbox.
export const NOTIFYING_EVENTS = new Set([
  'CREATED',
  'ROUTED',
  'REASSIGNED',
  'ASSIGNEE_CHANGED',
  'TRANSFER_REQUESTED',
  'TRANSFER_DECLINED',
  'TRANSFER_ACCEPTED',
  'INFO_REQUESTED',
  'IN_PROGRESS',
  'RESOLVED',
  'REOPENED',
  'CLOSED',
  'AUTO_CLOSED',
  'CANCELLED',
  'SLA_WARNING',
  'ESCALATED',
]);
export const NOTIFYING_MESSAGES = new Set(['REPLY', 'INFO']);

/**
 * The department side of a ticket is whoever picked it up; while nobody has, it is every member
 * of the department's staff. Alerts to the whole staff are in-app only (`appOnly`), so a busy
 * department's phones are not flooded on WhatsApp.
 * @param {{ type: 'event'|'message', action?: string, kind?: string, by?: string, to?: string }} record
 * @param {{ requester: string, assignee?: string }} ticket  ids as strings
 * @param {{ admins: string[], staff: string[], transferStaff: string[], transferRequestedBy?: string }} people
 * @returns {{ kind: string, recipient: string, appOnly?: boolean }[]}
 */
export function alertsFor(record, ticket, people) {
  const { requester, assignee } = ticket;
  const list = [];
  const add = (kind, ...recipients) => {
    for (const recipient of recipients.flat()) if (recipient) list.push({ kind, recipient });
  };
  const addStaff = (kind, staff) => {
    for (const recipient of staff) if (recipient) list.push({ kind, recipient, appOnly: true });
  };
  const department = (kind) => (assignee ? add(kind, assignee) : addStaff(kind, people.staff));

  if (record.type === 'message') {
    if (record.kind === 'REPLY') add('REPLY', requester);
    if (record.kind === 'INFO') department('INFO_ADDED');
  } else {
    switch (record.action) {
      case 'CREATED':
        add('RECEIPT', requester);
        // `to` is set when the ticket went straight to a department's queue.
        if (record.to) addStaff('ASSIGNED', people.staff);
        break;
      case 'ROUTED':
      case 'TRANSFER_ACCEPTED':
        addStaff('ASSIGNED', people.staff);
        add('SENT_TO_DEPARTMENT', requester);
        break;
      case 'TRANSFER_REQUESTED':
        addStaff('TRANSFER_REQUESTED', people.transferStaff);
        break;
      case 'TRANSFER_DECLINED':
        add('TRANSFER_DECLINED', people.transferRequestedBy);
        break;
      case 'INFO_REQUESTED':
        add('INFO_REQUESTED', requester);
        break;
      case 'IN_PROGRESS':
        add('WORK_STARTED', requester);
        break;
      case 'RESOLVED':
        add('RESOLVED', requester);
        break;
      case 'REOPENED':
        department('REOPENED');
        break;
      case 'CLOSED':
        department('CLOSED');
        break;
      case 'AUTO_CLOSED':
        add('CLOSED', requester);
        department('CLOSED');
        break;
      case 'CANCELLED':
        add('CANCELLED', requester);
        department('CANCELLED');
        break;
      case 'SLA_WARNING':
        department('SLA_WARNING');
        break;
      case 'ESCALATED':
        // Level 1 (nobody responded in time): the department; level 2 (not resolved in time):
        // the department and the escalation contacts, or every admin.
        department('ESCALATED');
        if (record.to === '2') add('ESCALATED', people.admins);
        break;
      default:
    }
  }

  // Nobody is alerted about their own action (the receipt is the one exception), and each
  // person gets one alert of each kind.
  const seen = new Set();
  return list.filter(({ kind, recipient }) => {
    const key = `${kind}:${recipient}`;
    if (seen.has(key) || (recipient === record.by && kind !== 'RECEIPT')) return false;
    seen.add(key);
    return true;
  });
}
