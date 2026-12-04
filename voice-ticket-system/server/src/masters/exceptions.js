// Master-data health: everything that would leave a ticket without an owner, or an employee
// without a usable contact. Shown on the admin "Exceptions" screen.
import {
  Category,
  Department,
  Employee,
  HodAssignment,
  ImportRun,
  OPEN_TICKET_STATUSES,
  Ticket,
} from '../models.js';
import { DEPARTMENT_OWNER_POPULATE, ownerOf } from '../routing/owner.js';
import { unownedTickets } from '../tickets/unowned.js';

export const STALE_IMPORT_DAYS = 30;

const brief = (doc) => doc && { _id: doc._id, code: doc.code, name: doc.name };

export async function masterExceptions(now = new Date()) {
  const serviceDepartments = await Department.find({ active: true, receivesTickets: true })
    .populate(DEPARTMENT_OWNER_POPULATE)
    .lean();
  const departmentsWithoutOwner = serviceDepartments.filter((d) => !ownerOf(d)).map(brief);
  const departmentsWithoutBackup = serviceDepartments
    .filter((d) => ownerOf(d) && !d.backupHod?.active)
    .map(brief);
  const departmentsWithInactiveHod = serviceDepartments
    .filter((d) => (d.hod && !d.hod.active) || (d.backupHod && !d.backupHod.active))
    .map(brief);

  const categories = await Category.find({ active: true })
    .populate({ path: 'department', populate: DEPARTMENT_OWNER_POPULATE })
    .lean();
  // Pointing at a department that no longer exists, is inactive or does not take tickets.
  const categoriesOrphaned = categories
    .filter((c) => !c.department?.active || !c.department.receivesTickets)
    .map((c) => ({ ...brief(c), department: brief(c.department) }));
  const categoriesWithoutOwner = categories
    .filter((c) => !ownerOf(c.department))
    .map((c) => ({ ...brief(c), department: brief(c.department) }));

  const inactiveIds = await Employee.find({ active: false }).distinct('_id');
  const openTicketsWithInactiveOwner = await Ticket.countDocuments({
    status: { $in: OPEN_TICKET_STATUSES },
    hod: { $in: inactiveIds },
  });
  const openTicketsWithoutOwner = await Ticket.countDocuments({
    status: { $in: OPEN_TICKET_STATUSES },
    hod: null,
  });
  const triageQueue = await Ticket.countDocuments({ status: 'TRIAGE' });

  const holders = await HodAssignment.find({ effectiveTo: null }).distinct('employee');
  const hodRoleWithoutPost = await Employee.find({ role: 'HOD', _id: { $nin: holders } })
    .select('employeeId name')
    .lean();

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
    departmentsWithoutOwner,
    departmentsWithoutBackup,
    departmentsWithInactiveHod,
    categoriesWithoutOwner,
    categoriesOrphaned,
    openTicketsWithInactiveOwner,
    openTicketsWithoutOwner,
    triageQueue,
    unowned: await unownedTickets({ now, limit: 100 }),
    hodRoleWithoutPost,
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
