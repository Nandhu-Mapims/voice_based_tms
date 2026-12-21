// Who may see and work on a ticket. Every ticket route goes through visibleTicket, so the rules
// are enforced in one place and a ticket someone may not see is simply "not found".
import mongoose from 'mongoose';
import { HttpError } from '../http.js';
import { Department, Ticket } from '../models.js';

export const sameId = (a, b) => a != null && b != null && String(a._id ?? a) === String(b._id ?? b);

/**
 * Ids (strings) of the active service departments the employee works in: those whose staff come
 * from the employee's home department (the department itself or one in its staffDepartments).
 */
export async function memberDepartments(employee) {
  const ids = new Set();
  const home = employee.department?._id ?? employee.department;
  if (home) {
    const departments = await Department.find({
      active: true,
      receivesTickets: true,
      $or: [{ _id: home }, { staffDepartments: home }],
    })
      .select('_id')
      .lean();
    for (const d of departments) ids.add(String(d._id));
  }
  return ids;
}

/** The departments the employee works in. */
export async function workAccess(employee) {
  return { members: await memberDepartments(employee) };
}

/**
 * How the employee relates to the ticket.
 * - member: on the staff of the ticket's department; sees it, may pick it up, and may change its
 *   priority or ask another department to take it
 * - assignee: picked it up (or still holds it after leaving the department's staff)
 * - transferTarget: on the staff of the department a pending transfer would move it to
 * - staff: may do the work (reply, ask, resolve): the assignee, or an admin
 * - masked: an admin who is not involved in a restricted ticket sees only its routing data
 */
export function relationTo(ticket, employee, members) {
  const requester = sameId(ticket.requester, employee._id);
  const departmentId = ticket.department && String(ticket.department._id ?? ticket.department);
  const member = Boolean(departmentId) && members.has(departmentId);
  const assignee = sameId(ticket.assignee, employee._id);
  const transferTarget =
    ticket.transfer?.status === 'PENDING' &&
    members.has(String(ticket.transfer.toDepartment?._id ?? ticket.transfer.toDepartment));
  const admin = employee.role === 'ADMIN';
  const involved = requester || member || assignee || transferTarget;
  return {
    requester,
    member,
    assignee,
    transferTarget,
    admin,
    // Staff can do the work; an uninvolved admin on a restricted ticket cannot.
    staff: assignee || (admin && !ticket.restricted) || (admin && involved),
    canRead: involved || admin,
    masked: Boolean(ticket.restricted) && admin && !involved,
  };
}

/** Loads a ticket the employee may see, with their relation to it; anything else is a 404. */
export async function visibleTicket(id, employee) {
  if (!mongoose.isValidObjectId(id)) throw new HttpError(404, 'Ticket not found');
  const ticket = await Ticket.findById(id);
  if (!ticket) throw new HttpError(404, 'Ticket not found');
  const { members } = await workAccess(employee);
  const relation = relationTo(ticket, employee, members);
  if (!relation.canRead) throw new HttpError(404, 'Ticket not found');
  return { ticket, relation, members };
}

/**
 * Mongo filter for the work queue: every ticket of the departments the employee works in, what
 * they picked up, and transfers their departments must decide on (admins: everything).
 */
export function queueFilter(employee, members) {
  if (employee.role === 'ADMIN') return {};
  const departments = [...members].map((id) => new mongoose.Types.ObjectId(id));
  return {
    $or: [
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
