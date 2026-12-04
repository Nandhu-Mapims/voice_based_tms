// Who is alerted about what. Pure: the dispatcher resolves the people, this decides.
// Messages carry only the ticket number, the department and what happened, never the issue text,
// so nothing sensitive (HR details, patient identifiers) reaches WhatsApp.

/** Alert kinds, in the order the admin Notifications page lists their WhatsApp templates. */
export const NOTIFICATION_KINDS = [
  'RECEIPT', // the requester's submission receipt (WhatsApp only: the screen already shows it)
  'ASSIGNED', // a ticket reached the HoD who owns it now
  'DELEGATED', // work was delegated to a member of staff
  'SENT_TO_DEPARTMENT', // the requester's ticket went to (or was moved to) a department
  'TRANSFER_REQUESTED', // another department asks this HoD to take a ticket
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
 * @param {{ type: 'event'|'message', action?: string, kind?: string, by?: string, to?: string }} record
 * @param {{ requester: string, hod?: string, assignee?: string }} ticket  ids as strings
 * @param {{ admins: string[], backupHod?: string, transferHeads: string[], transferRequestedBy?: string }} people
 * @returns {{ kind: string, recipient: string }[]}
 */
export function alertsFor(record, ticket, people) {
  const { requester, hod, assignee } = ticket;
  const department = [hod, assignee];
  const list = [];
  const add = (kind, ...recipients) => {
    for (const recipient of recipients.flat()) if (recipient) list.push({ kind, recipient });
  };

  if (record.type === 'message') {
    if (record.kind === 'REPLY') add('REPLY', requester);
    if (record.kind === 'INFO') add('INFO_ADDED', department);
  } else {
    switch (record.action) {
      case 'CREATED':
        add('RECEIPT', requester);
        add('ASSIGNED', record.to);
        break;
      case 'ROUTED':
      case 'TRANSFER_ACCEPTED':
        add('ASSIGNED', record.to);
        add('SENT_TO_DEPARTMENT', requester);
        break;
      case 'REASSIGNED':
        add('ASSIGNED', record.to);
        break;
      case 'ASSIGNEE_CHANGED':
        add('DELEGATED', record.to);
        break;
      case 'TRANSFER_REQUESTED':
        add('TRANSFER_REQUESTED', people.transferHeads);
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
        add('REOPENED', department);
        break;
      case 'CLOSED':
        add('CLOSED', department);
        break;
      case 'AUTO_CLOSED':
        add('CLOSED', requester, department);
        break;
      case 'CANCELLED':
        add('CANCELLED', requester, department);
        break;
      case 'SLA_WARNING':
        add('SLA_WARNING', department);
        break;
      case 'ESCALATED':
        // Level 1: the department's backup HoD; level 2: administrators. The owner always hears.
        add('ESCALATED', department);
        add('ESCALATED', record.to === '1' ? people.backupHod : people.admins);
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
