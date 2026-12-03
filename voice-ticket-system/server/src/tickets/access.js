// Who may see and work on a ticket. Every ticket route goes through visibleTicket, so the rules
// are enforced in one place and a ticket someone may not see is simply "not found".
import mongoose from 'mongoose';
import { HttpError } from '../http.js';
import { Department, Ticket } from '../models.js';

export const sameId = (a, b) => a != null && b != null && String(a._id ?? a) === String(b._id ?? b);

/** Ids of the active departments the employee currently heads as primary or backup HoD. */
export async function ledDepartments(employee) {
  if (employee.role === 'EMPLOYEE') return new Set();
  const departments = await Department.find({
    active: true,
    $or: [{ hod: employee._id }, { backupHod: employee._id }],
  })
    .select('_id')
    .lean();
  return new Set(departments.map((d) => String(d._id)));
}

/**
 * How the employee relates to the ticket.
 * - department: works on it for the receiving department (its current owner, a HoD of the
 *   department, or the staff member it was delegated to)
 * - transferTarget: heads the department a pending transfer would move it to
 * - masked: an admin who is not involved in a restricted ticket sees only its routing data
 */
export function relationTo(ticket, employee, led) {
  const requester = sameId(ticket.requester, employee._id);
  const owner = sameId(ticket.hod, employee._id);
  const lead =
    Boolean(ticket.department) && led.has(String(ticket.department._id ?? ticket.department));
  const assignee = sameId(ticket.assignee, employee._id);
  const transferTarget =
    ticket.transfer?.status === 'PENDING' &&
    led.has(String(ticket.transfer.toDepartment?._id ?? ticket.transfer.toDepartment));
  const admin = employee.role === 'ADMIN';
  const department = owner || lead || assignee;
  const involved = requester || department || transferTarget;
  return {
    requester,
    owner,
    lead,
    assignee,
    transferTarget,
    admin,
    department,
    // Staff can act on the work; an uninvolved admin on a restricted ticket cannot.
    staff: department || (admin && !ticket.restricted) || (admin && involved),
    canRead: involved || admin,
    masked: Boolean(ticket.restricted) && admin && !involved,
  };
}

/** Loads a ticket the employee may see, with their relation to it; anything else is a 404. */
export async function visibleTicket(id, employee) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Ticket not found');
  const ticket = await Ticket.findById(id);
  if (!ticket) throw new HttpError(404, 'Ticket not found');
  const led = await ledDepartments(employee);
  const relation = relationTo(ticket, employee, led);
  if (!relation.canRead) throw new HttpError(404, 'Ticket not found');
  return { ticket, relation, led };
}

/** Mongo filter for the work queue: what the employee handles or must decide on. */
export function queueFilter(employee, led) {
  if (employee.role === 'ADMIN') return {};
  const departments = [...led].map((id) => new mongoose.Types.ObjectId(id));
  return {
    $or: [
      { hod: employee._id },
      { assignee: employee._id },
      ...(departments.length
        ? [
            { department: { $in: departments } },
            { 'transfer.status': 'PENDING', 'transfer.toDepartment': { $in: departments } },
          ]
        : []),
    ],
  };
}
