/**
 * The employee who should own a department's tickets now: the primary HoD if active, otherwise
 * the backup HoD if active, otherwise nobody (the ticket goes to triage).
 * Expects `hod` and `backupHod` populated with at least `active` (DEPARTMENT_OWNER_POPULATE).
 */
export function ownerOf(department) {
  if (!department?.active || !department.receivesTickets) return null;
  for (const holder of [department.hod, department.backupHod]) {
    if (holder && typeof holder === 'object' && holder.active === true) return holder._id;
  }
  return null;
}

/** Mongoose populate spec that gives ownerOf what it needs. */
export const DEPARTMENT_OWNER_POPULATE = [
  { path: 'hod', select: 'active name employeeId' },
  { path: 'backupHod', select: 'active name employeeId' },
];
