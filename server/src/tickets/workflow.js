// The ticket workflow: which actions each person may take in each state. Pure, so the table can
// be tested directly; the API offers exactly these actions and refuses everything else.

export const ACTIONS = [
  'START', // start work (an admin working on a ticket nobody picked up)
  'TAKE', // a member of the department's staff picks up an unpicked ticket and starts work
  'RELEASE', // whoever picked it up hands it back to the department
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
  'TRANSFER_ACCEPT', // a member of the receiving department's staff (or an admin) takes it
  'TRANSFER_DECLINE', // with a reason; an admin settles a disagreement by routing it
  'CANCEL', // with a reason: the requester, the department (a ticket raised by mistake) or an admin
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
 * @param {{ status: string, closedAt?: Date, assignee?: unknown, transfer?: { status?: string } }} ticket
 * @param {ReturnType<typeof import('./access.js').relationTo>} r
 * @param {{ now: Date, reopenWindowDays: number }} policy
 */
export function allowedActions(ticket, r, { now, reopenWindowDays }) {
  const { status } = ticket;
  const pending = ticket.transfer?.status === 'PENDING';
  // Who speaks for the ticket in its department: whoever picked it up; while nobody has, anyone
  // on the department's staff. Admins who may work on it too.
  const holder = ticket.assignee ? r.assignee : r.member;
  const team = holder || (r.admin && r.staff);
  const can = {
    START: status === 'ASSIGNED' && r.staff,
    TAKE: r.member && WORKING.includes(status) && !ticket.assignee,
    RELEASE: r.assignee && WORKING.includes(status),
    // Anyone on the department's staff can add to the working notes, picked up or not.
    NOTE: r.staff || r.member,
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
    PRIORITY: team && [...NOT_FINISHED, 'RESOLVED'].includes(status),
    TRANSFER_REQUEST: holder && WORKING.includes(status) && !pending,
    TRANSFER_WITHDRAW: pending && team,
    TRANSFER_ACCEPT: pending && (r.transferTarget || (r.admin && !r.masked)),
    TRANSFER_DECLINE: pending && (r.transferTarget || (r.admin && !r.masked)),
    CANCEL:
      (r.requester && NOT_FINISHED.includes(status)) ||
      // The department, for a ticket raised by mistake: whoever picked it up, or while nobody
      // has, anyone on its staff. The reason is shown to the requester.
      (holder && WORKING.includes(status)) ||
      (r.admin && !r.masked && [...NOT_FINISHED, 'RESOLVED'].includes(status)),
  };
  return ACTIONS.filter((action) => can[action]);
}
