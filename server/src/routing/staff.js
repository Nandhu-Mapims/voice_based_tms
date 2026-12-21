// A department's staff: the active employees whose home department is the department itself or
// one of its staffDepartments (HR departments an admin ticks on the Departments page). Tickets go
// to the department, every one of its staff sees them, and any of them picks one up. A department
// can receive tickets only while it is active, receives tickets and has at least one staff member.
import { Department, Employee } from '../models.js';

const id = (value) => value?._id ?? value;

/** Home departments whose employees are the department's staff. */
export const staffHomes = (department) => [id(department), ...(department.staffDepartments ?? [])];

/** Mongo filter for the department's active staff. */
export const staffFilter = (department) => ({
  active: true,
  department: { $in: staffHomes(department) },
});

/** Ids (strings) of the given departments that can receive tickets now; one query. */
export async function staffedDepartments(departments) {
  const homes = new Set(
    (await Employee.distinct('department', { active: true })).map((d) => String(d)),
  );
  return new Set(
    departments
      .filter((d) => d?.active && d.receivesTickets)
      .filter((d) => staffHomes(d).some((home) => homes.has(String(id(home)))))
      .map((d) => String(d._id)),
  );
}

/** Whether one department (a document, or an id) can receive tickets now. */
export async function isStaffed(department) {
  const doc =
    department && typeof department === 'object' && 'receivesTickets' in department
      ? department
      : await Department.findById(id(department)).lean();
  if (!doc?.active || !doc.receivesTickets) return false;
  return Boolean(await Employee.exists(staffFilter(doc)));
}

/** Ids (strings) of the department's active staff. */
export async function staffIds(department) {
  const doc =
    department && typeof department === 'object' && 'staffDepartments' in department
      ? department
      : await Department.findById(id(department)).select('staffDepartments').lean();
  if (!doc) return [];
  const rows = await Employee.find(staffFilter(doc)).select('_id').lean();
  return rows.map((e) => String(e._id));
}
