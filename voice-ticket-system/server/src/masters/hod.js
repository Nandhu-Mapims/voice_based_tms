// The only code that changes a department's HoDs or deactivates an employee, so that
// assignment history, roles and open tickets always move together.
import { recordAudit } from '../audit.js';
import {
  AccessCode,
  Department,
  Employee,
  HodAssignment,
  OPEN_TICKET_STATUSES,
  Ticket,
} from '../models.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from '../routing/owner.js';
import { HttpError } from '../http.js';

const FIELD_FOR_ROLE = { PRIMARY: 'hod', BACKUP: 'backupHod' };
const sameId = (a, b) => String(a ?? '') === String(b ?? '');

async function loadDepartmentWithOwners(departmentId) {
  return Department.findById(departmentId).populate(DEPARTMENT_OWNER_POPULATE);
}

/**
 * Moves a department's open tickets held by `fromEmployeeId` to the department's current owner,
 * or to triage when there is none. Returns the number of tickets moved.
 */
async function moveOpenTickets({ departmentId, fromEmployeeId, actor, reason }) {
  const department = await loadDepartmentWithOwners(departmentId);
  const owner = ownerOf(department);
  if (owner && sameId(owner, fromEmployeeId)) return 0;
  const tickets = await Ticket.find({
    department: departmentId,
    hod: fromEmployeeId,
    status: { $in: OPEN_TICKET_STATUSES },
  });
  for (const ticket of tickets) {
    ticket.hod = owner ?? undefined;
    if (!owner) {
      ticket.status = 'TRIAGE';
      ticket.assignee = undefined;
    }
    ticket.events.push({
      by: actor,
      action: 'REASSIGNED',
      from: String(fromEmployeeId),
      to: owner ? String(owner) : '',
      note: owner ? reason : `${reason}. No active HoD or backup: returned to triage`,
    });
    await ticket.save();
  }
  return tickets.length;
}

/** Keeps `role` in step with assignments: HOD while holding one, EMPLOYEE once none remain. */
async function syncHodRole(employeeId, actor) {
  if (!employeeId) return;
  const employee = await Employee.findById(employeeId);
  if (!employee || employee.role === 'ADMIN') return;
  const holds = await HodAssignment.exists({ employee: employeeId, effectiveTo: null });
  const role = holds ? 'HOD' : 'EMPLOYEE';
  if (employee.role === role) return;
  const from = employee.role;
  employee.role = role;
  await employee.save();
  await recordAudit({
    actor,
    action: 'ROLE_SYNCED',
    entity: 'Employee',
    entityId: employee._id,
    changes: { role: { from, to: role } },
    reason: holds ? 'Assigned as HoD' : 'No longer holds a HoD assignment',
  });
}

/**
 * Sets or clears a department's primary or backup HoD, effective now.
 * @returns {{ department, ticketsMoved: number }}
 */
export async function setHod({ departmentId, role, employeeId, actor, reason }) {
  const field = FIELD_FOR_ROLE[role];
  if (!field) throw new HttpError(400, 'Role must be PRIMARY or BACKUP');
  if (!reason?.trim()) throw new HttpError(400, 'A reason is required');
  const department = await Department.findById(departmentId);
  if (!department) throw new HttpError(404, 'Department not found');
  if (employeeId && !department.receivesTickets)
    throw new HttpError(400, 'Only a department that receives tickets can have a HoD');

  const previous = department[field] ?? null;
  if (sameId(previous, employeeId)) return { department, ticketsMoved: 0 };

  if (employeeId) {
    const employee = await Employee.findById(employeeId);
    if (!employee?.active) throw new HttpError(400, 'HoD must be an active employee');
    const otherField = field === 'hod' ? 'backupHod' : 'hod';
    if (sameId(department[otherField], employeeId))
      throw new HttpError(400, 'The same person cannot be both primary and backup HoD');
  }

  const now = new Date();
  await HodAssignment.updateMany(
    { department: department._id, role, effectiveTo: null },
    { $set: { effectiveTo: now, endedBy: actor, endReason: reason } },
  );
  if (employeeId) {
    await HodAssignment.create({
      department: department._id,
      employee: employeeId,
      role,
      effectiveFrom: now,
      assignedBy: actor,
      reason,
    });
  }
  department[field] = employeeId || undefined;
  await department.save();

  await recordAudit({
    actor,
    action: employeeId ? 'HOD_ASSIGNED' : 'HOD_CLEARED',
    entity: 'Department',
    entityId: department._id,
    changes: { [field]: { from: previous, to: employeeId || null } },
    reason,
  });

  await syncHodRole(employeeId, actor);
  await syncHodRole(previous, actor);

  // The previous holder's open tickets in this department follow the new owner.
  const ticketsMoved = previous
    ? await moveOpenTickets({
        departmentId: department._id,
        fromEmployeeId: previous,
        actor,
        reason: `HoD change: ${reason}`,
      })
    : 0;
  return { department, ticketsMoved };
}

/**
 * Disables sign-in, ends the employee's sessions and HoD assignments, and moves their open
 * tickets to each department's backup/new owner or to triage. Past tickets are kept.
 */
export async function deactivateEmployee({ employeeId, actor, reason, importRun }) {
  const employee = await Employee.findById(employeeId);
  if (!employee) throw new HttpError(404, 'Employee not found');
  if (!employee.active) return { ticketsMoved: 0 };

  employee.active = false;
  employee.deactivatedAt = new Date();
  employee.sessionVersion = (employee.sessionVersion ?? 0) + 1;
  await employee.save();
  await AccessCode.deleteOne({ employee: employee._id }); // an unused code dies with the account
  await recordAudit({
    actor,
    action: 'EMPLOYEE_DEACTIVATED',
    entity: 'Employee',
    entityId: employee._id,
    changes: { active: { from: true, to: false } },
    reason,
    importRun,
  });

  let ticketsMoved = 0;
  const held = await Department.find({
    $or: [{ hod: employee._id }, { backupHod: employee._id }],
  });
  for (const department of held) {
    for (const role of ['PRIMARY', 'BACKUP']) {
      if (sameId(department[FIELD_FOR_ROLE[role]], employee._id)) {
        const result = await setHod({
          departmentId: department._id,
          role,
          employeeId: null,
          actor,
          reason: `Employee deactivated: ${reason}`,
        });
        ticketsMoved += result.ticketsMoved;
      }
    }
  }

  // Tickets still held in other departments (for example after an earlier HoD change).
  const departments = await Ticket.distinct('department', {
    hod: employee._id,
    status: { $in: OPEN_TICKET_STATUSES },
  });
  for (const departmentId of departments) {
    ticketsMoved += await moveOpenTickets({
      departmentId,
      fromEmployeeId: employee._id,
      actor,
      reason: `Employee deactivated: ${reason}`,
    });
  }

  // Work delegated to them goes back to the ticket's owner.
  const delegated = await Ticket.find({
    assignee: employee._id,
    status: { $in: OPEN_TICKET_STATUSES },
  });
  for (const ticket of delegated) {
    ticket.assignee = undefined;
    ticket.events.push({
      by: actor,
      action: 'ASSIGNEE_CHANGED',
      from: String(employee._id),
      note: `Delegation removed: employee deactivated (${reason})`,
      internal: true,
    });
    await ticket.save();
  }
  return { ticketsMoved };
}

export async function reactivateEmployee({ employeeId, actor, reason, importRun }) {
  const employee = await Employee.findById(employeeId);
  if (!employee) throw new HttpError(404, 'Employee not found');
  if (employee.active) return;
  employee.active = true;
  employee.deactivatedAt = undefined;
  await employee.save();
  await recordAudit({
    actor,
    action: 'EMPLOYEE_REACTIVATED',
    entity: 'Employee',
    entityId: employee._id,
    changes: { active: { from: false, to: true } },
    reason,
    importRun,
  });
}
