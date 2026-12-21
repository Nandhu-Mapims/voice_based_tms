// Tickets nobody can work on (plan Phase 10 gate: "pilot tickets have no unowned cases"). Shown
// on the admin Exceptions page and counted in the pilot report. A ticket is unowned when it
// - has waited in triage longer than TRIAGE_WAIT_HOURS (admins route triage; nobody is alerted),
// - is open in a department that has no active staff to pick it up (or no department at all),
// - was picked up by someone who has since been deactivated, or
// - waits on a transfer to a department that has no active staff to accept it.
import mongoose from 'mongoose';
import { Department, Employee, OPEN_TICKET_STATUSES, Ticket } from '../models.js';
import { staffedDepartments } from '../routing/staff.js';

export const TRIAGE_WAIT_HOURS = 4;
export const UNOWNED_REASONS = {
  TRIAGE_WAITING: `In triage for more than ${TRIAGE_WAIT_HOURS} hours`,
  NO_STAFF: 'Open in a department with no active staff',
  INACTIVE_ASSIGNEE: 'Picked up by someone who has been deactivated',
  TRANSFER_NO_STAFF: 'Transfer waiting for a department with no active staff',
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

  const departments = await Department.find({ receivesTickets: true }).lean();
  const staffed = [...(await staffedDepartments(departments))].map(
    (id) => new mongoose.Types.ObjectId(id),
  );
  const groups = [
    ['TRIAGE_WAITING', where({ status: 'TRIAGE', createdAt: { $lt: triageCut } })],
    ['NO_STAFF', open({ department: { $nin: staffed } })],
    ['INACTIVE_ASSIGNEE', open({ assignee: { $in: inactive } })],
    [
      'TRANSFER_NO_STAFF',
      open({ 'transfer.status': 'PENDING', 'transfer.toDepartment': { $nin: staffed } }),
    ],
  ];
  const found = new Map();
  for (const [reason, query] of groups) {
    const rows = await Ticket.find(query).select(FIELDS).populate('department', 'name').lean();
    for (const row of rows)
      if (!found.has(String(row._id))) found.set(String(row._id), { row, reason });
  }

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
