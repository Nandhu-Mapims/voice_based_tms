// The only code that deactivates or reactivates an employee, so that sessions and the
// tickets they had picked up always move together.
import { recordAudit } from '../audit.js';
import { Employee, OPEN_TICKET_STATUSES, Ticket } from '../models.js';
import { HttpError } from '../http.js';

/**
 * Disables sign-in, ends the employee's sessions and hands every open ticket they had picked up
 * back to its department's queue, where anyone on its staff can pick it up. Past tickets are kept.
 * @returns {{ ticketsMoved: number }}
 */
export async function deactivateEmployee({ employeeId, actor, reason, importRun }) {
  const employee = await Employee.findById(employeeId);
  if (!employee) throw new HttpError(404, 'Employee not found');
  if (!employee.active) return { ticketsMoved: 0 };

  employee.active = false;
  employee.deactivatedAt = new Date();
  employee.sessionVersion = (employee.sessionVersion ?? 0) + 1;
  await employee.save();
  await recordAudit({
    actor,
    action: 'EMPLOYEE_DEACTIVATED',
    entity: 'Employee',
    entityId: employee._id,
    changes: { active: { from: true, to: false } },
    reason,
    importRun,
  });

  const picked = await Ticket.find({
    assignee: employee._id,
    status: { $in: OPEN_TICKET_STATUSES },
  });
  for (const ticket of picked) {
    ticket.assignee = undefined;
    ticket.events.push({
      by: actor,
      action: 'ASSIGNEE_CHANGED',
      from: String(employee._id),
      note: `Handed back to the department: employee deactivated (${reason})`,
      internal: true,
    });
    await ticket.save();
  }
  return { ticketsMoved: picked.length };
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
