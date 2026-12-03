// Deterministic routing makes a wrong or ambiguous suggestion visible to triage.

/**
 * The employee who should own a department's tickets now: the primary HoD if active, otherwise
 * the backup HoD if active, otherwise nobody (the ticket goes to triage).
 * Expects `hod` and `backupHod` populated with at least `active`.
 */
export function ownerOf(department) {
  if (!department?.active || !department.receivesTickets) return null;
  for (const holder of [department.hod, department.backupHod]) {
    if (holder && typeof holder === 'object' && holder.active === true) return holder._id;
  }
  return null;
}

export function suggestRoute(description, categories) {
  const words = String(description || '').toLocaleLowerCase('en-IN');
  const ranked = categories
    .map((category) => {
      const score = (category.keywords || []).reduce((total, keyword) => {
        const term = String(keyword).toLocaleLowerCase('en-IN').trim();
        if (!term || !words.includes(term)) return total;
        return total + Math.max(1, term.split(/\s+/).length);
      }, 0);
      return { category, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!ranked.length || (ranked[1] && ranked[0].score === ranked[1].score)) return null;
  const winner = ranked[0].category;
  const owner = ownerOf(winner.department);
  if (!owner) return null;
  return { category: winner, department: winner.department, hod: owner };
}

/** Mongoose populate spec that gives ownerOf what it needs. */
export const DEPARTMENT_OWNER_POPULATE = [
  { path: 'hod', select: 'active name employeeId' },
  { path: 'backupHod', select: 'active name employeeId' },
];
