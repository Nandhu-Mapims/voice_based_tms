// Master-data health: everything that would leave a ticket with nobody to pick it up, or an
// employee without a usable contact. Shown on the admin "Exceptions" screen.
import {
  Category,
  Department,
  Employee,
  ImportRun,
  OPEN_TICKET_STATUSES,
  Ticket,
} from '../models.js';
import { staffedDepartments } from '../routing/staff.js';
import { unownedTickets } from '../tickets/unowned.js';

export const STALE_IMPORT_DAYS = 30;

const brief = (doc) => doc && { _id: doc._id, code: doc.code, name: doc.name };

export async function masterExceptions(now = new Date()) {
  const serviceDepartments = await Department.find({ active: true, receivesTickets: true }).lean();
  const staffed = await staffedDepartments(serviceDepartments);
  // Tickets sent there would wait in triage: nobody works in the department.
  const departmentsWithoutStaff = serviceDepartments
    .filter((d) => !staffed.has(String(d._id)))
    .map(brief);

  const categories = await Category.find({ active: true }).populate('department').lean();
  // Pointing at a department that no longer exists, is inactive or does not take tickets.
  const categoriesOrphaned = categories
    .filter((c) => !c.department?.active || !c.department.receivesTickets)
    .map((c) => ({ ...brief(c), department: brief(c.department) }));
  const categoriesWithoutStaff = categories
    .filter((c) => c.department && !staffed.has(String(c.department._id)))
    .map((c) => ({ ...brief(c), department: brief(c.department) }));

  const inactiveIds = await Employee.find({ active: false }).distinct('_id');
  const openTicketsWithInactiveAssignee = await Ticket.countDocuments({
    status: { $in: OPEN_TICKET_STATUSES },
    assignee: { $in: inactiveIds },
  });
  const triageQueue = await Ticket.countDocuments({ status: 'TRIAGE' });

  const active = { active: true };
  const employees = {
    active: await Employee.countDocuments(active),
    withoutPhone: await Employee.countDocuments({ ...active, phone: null }),
    phoneUnverified: await Employee.countDocuments({
      ...active,
      phone: { $ne: null },
      phoneVerified: { $ne: true },
    }),
    withoutDepartment: await Employee.countDocuments({ ...active, department: null }),
    notActivated: await Employee.countDocuments({ ...active, passwordHash: null }),
  };

  const lastImport = await ImportRun.findOne({ kind: 'EMPLOYEES', status: 'COMMITTED' })
    .sort({ committedAt: -1 })
    .select('committedAt fileName preview.summary')
    .lean();
  const importAgeDays = lastImport
    ? Math.floor((now - lastImport.committedAt) / (24 * 60 * 60 * 1000))
    : null;

  return {
    departmentsWithoutStaff,
    categoriesWithoutStaff,
    categoriesOrphaned,
    openTicketsWithInactiveAssignee,
    triageQueue,
    unowned: await unownedTickets({ now, limit: 100 }),
    employees,
    lastImport: lastImport && {
      _id: lastImport._id,
      fileName: lastImport.fileName,
      committedAt: lastImport.committedAt,
      ageDays: importAgeDays,
      // Rows the import could not use, and rows sharing an employee ID with another row.
      errorRows: lastImport.preview?.summary?.errors ?? null,
      duplicateRows: lastImport.preview?.summary?.duplicateRows ?? null,
    },
    importIsStale: importAgeDays === null || importAgeDays > STALE_IMPORT_DAYS,
  };
}
