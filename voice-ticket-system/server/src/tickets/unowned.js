// Tickets nobody is working on (plan Phase 10 gate: "pilot tickets have no unowned cases"). Shown
// on the admin Exceptions page and counted in the pilot report. A ticket is unowned when it
// - has waited in triage longer than TRIAGE_WAIT_HOURS (admins route triage; nobody is alerted),
// - is open with no owner, or with an owner or delegate who has been deactivated, or
// - waits on a transfer to a department that has no active HoD or backup to accept it.
import { Employee, OPEN_TICKET_STATUSES, Ticket } from '../models.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from '../routing/owner.js';

export const TRIAGE_WAIT_HOURS = 4;
export const UNOWNED_REASONS = {
  TRIAGE_WAITING: `In triage for more than ${TRIAGE_WAIT_HOURS} hours`,
  NO_OWNER: 'Open with no owner',
  INACTIVE_OWNER: 'Owner has been deactivated',
  INACTIVE_ASSIGNEE: 'Delegated to someone who has been deactivated',
  TRANSFER_NO_OWNER: 'Transfer waiting for a department with no HoD',
};
const FIELDS = 'number status createdAt department transfer.toDepartment';

/**
 * @returns {Promise<{ total: number, tickets: { _id, number, status, createdAt, department,
 *   reason: keyof UNOWNED_REASONS }[] }>}  oldest first, each ticket once (first reason found)
 */
export async function unownedTickets({ now = new Date(), limit = 200, filter = {} } = {}) {
  // The caller's filter (e.g. the pilot period) and each condition must both hold.
  const where = (condition) => ({ $and: [filter, condition] });
  const open = (condition) => where({ status: { $in: OPEN_TICKET_STATUSES }, ...condition });
  const inactive = await Employee.find({ active: false }).distinct('_id');
  const triageCut = new Date(now.getTime() - TRIAGE_WAIT_HOURS * 60 * 60 * 1000);

  const groups = [
    ['TRIAGE_WAITING', where({ status: 'TRIAGE', createdAt: { $lt: triageCut } })],
    ['NO_OWNER', open({ hod: null })],
    ['INACTIVE_OWNER', open({ hod: { $in: inactive } })],
    ['INACTIVE_ASSIGNEE', open({ assignee: { $in: inactive } })],
  ];
  const found = new Map();
  for (const [reason, query] of groups) {
    const rows = await Ticket.find(query).select(FIELDS).populate('department', 'name').lean();
    for (const row of rows)
      if (!found.has(String(row._id))) found.set(String(row._id), { row, reason });
  }
  const transfers = await Ticket.find(open({ 'transfer.status': 'PENDING' }))
    .select(FIELDS)
    .populate('department', 'name')
    .populate({ path: 'transfer.toDepartment', populate: DEPARTMENT_OWNER_POPULATE })
    .lean();
  for (const row of transfers)
    if (!ownerOf(row.transfer?.toDepartment) && !found.has(String(row._id)))
      found.set(String(row._id), { row, reason: 'TRANSFER_NO_OWNER' });

  const tickets = [...found.values()]
    .sort((a, b) => a.row.createdAt - b.row.createdAt)
    .map(({ row, reason }) => ({
      _id: row._id,
      number: row.number,
      status: row.status,
      createdAt: row.createdAt,
      department: row.department?.name ?? null,
      reason,
    }));
  return { total: tickets.length, tickets: tickets.slice(0, limit) };
}
