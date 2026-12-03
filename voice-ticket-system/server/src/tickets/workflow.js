// The ticket workflow: which actions each person may take in each state. Pure, so the table can
// be tested directly; the API offers exactly these actions and refuses everything else.

export const ACTIONS = [
  'START', // acknowledge and start work
  'ASSIGN', // delegate to a member of the department's staff (or take it back)
  'NOTE', // private work note for the department
  'REPLY', // public update for the requester
  'REQUEST_INFO', // ask the requester a question; the resolution clock pauses
  'ADD_INFO', // the requester adds information or answers a question
  'RESOLVE', // with a resolution summary; waits for the requester to confirm
  'CONFIRM', // the requester confirms the fix and the ticket closes
  'REOPEN', // the requester rejects the fix, or reopens a closed ticket within the window
  'PRIORITY', // change the priority, with a reason; due times are recalculated
  'TRANSFER_REQUEST', // ask another department to take the ticket, with a reason
  'TRANSFER_WITHDRAW',
  'TRANSFER_ACCEPT', // the receiving department's HoD (or an admin) takes it
  'TRANSFER_DECLINE', // with a reason; an admin settles a disagreement by routing it
  'CANCEL', // with a reason
];

const WORKING = ['ASSIGNED', 'IN_PROGRESS', 'INFO_REQUESTED'];
const NOT_FINISHED = ['TRIAGE', ...WORKING];
const DAY = 24 * 60 * 60 * 1000;

/** Actions that need text, and what it is called in error messages. */
export const TEXT_REQUIRED = {
  NOTE: 'The note',
  REPLY: 'The reply',
  REQUEST_INFO: 'The question',
  ADD_INFO: 'The information',
  RESOLVE: 'The resolution summary',
  REOPEN: 'The reason',
  PRIORITY: 'The reason',
  TRANSFER_REQUEST: 'The reason',
  TRANSFER_DECLINE: 'The reason',
  CANCEL: 'The reason',
};

/**
 * @param {{ status: string, closedAt?: Date, transfer?: { status?: string } }} ticket
 * @param {ReturnType<typeof import('./access.js').relationTo>} r
 * @param {{ now: Date, reopenWindowDays: number }} policy
 */
export function allowedActions(ticket, r, { now, reopenWindowDays }) {
  const { status } = ticket;
  const pending = ticket.transfer?.status === 'PENDING';
  const head = r.owner || r.lead || (r.admin && r.staff);
  const can = {
    START: status === 'ASSIGNED' && r.staff,
    ASSIGN: WORKING.includes(status) && head,
    NOTE: r.staff,
    REPLY: r.staff && !['CLOSED', 'CANCELLED'].includes(status),
    REQUEST_INFO: r.staff && ['ASSIGNED', 'IN_PROGRESS'].includes(status),
    ADD_INFO: r.requester && !['CLOSED', 'CANCELLED'].includes(status),
    RESOLVE: r.staff && WORKING.includes(status),
    CONFIRM: r.requester && status === 'RESOLVED',
    REOPEN:
      (r.requester &&
        (status === 'RESOLVED' ||
          (status === 'CLOSED' &&
            ticket.closedAt &&
            now - ticket.closedAt <= reopenWindowDays * DAY))) ||
      (r.admin && !r.masked && status === 'CLOSED'),
    PRIORITY: head && [...NOT_FINISHED, 'RESOLVED'].includes(status),
    TRANSFER_REQUEST: (r.owner || r.lead) && WORKING.includes(status) && !pending,
    TRANSFER_WITHDRAW: pending && head,
    TRANSFER_ACCEPT: pending && (r.transferTarget || (r.admin && !r.masked)),
    TRANSFER_DECLINE: pending && (r.transferTarget || (r.admin && !r.masked)),
    CANCEL:
      (r.requester && NOT_FINISHED.includes(status)) ||
      (r.admin && !r.masked && [...NOT_FINISHED, 'RESOLVED'].includes(status)),
  };
  return ACTIONS.filter((action) => can[action]);
}
