// Phase 2 master data: departments that receive tickets, HoD assignment history, import runs
// and audit events. Every step is safe to re-run.
export const description =
  'Receiving departments, HoD assignment history, import and audit collections';

export async function up(db) {
  const departments = db.collection('departments');

  // Departments that already own categories are service departments; the rest are home departments.
  const owning = await db.collection('categories').distinct('department');
  await departments.updateMany(
    { receivesTickets: { $exists: false }, _id: { $in: owning } },
    { $set: { receivesTickets: true } },
  );
  await departments.updateMany(
    { receivesTickets: { $exists: false } },
    { $set: { receivesTickets: false } },
  );

  // Record each existing HoD as a current PRIMARY assignment.
  const assignments = db.collection('hod_assignments');
  const now = new Date();
  for (const department of await departments.find({ hod: { $ne: null } }).toArray()) {
    const current = await assignments.findOne({
      department: department._id,
      role: 'PRIMARY',
      effectiveTo: null,
    });
    if (current) continue;
    await assignments.insertOne({
      department: department._id,
      employee: department.hod,
      role: 'PRIMARY',
      effectiveFrom: now,
      reason: 'Recorded by migration 002 (assigned before HoD history existed)',
      createdAt: now,
      updatedAt: now,
    });
  }

  await assignments.createIndexes([
    {
      key: { department: 1, role: 1, effectiveFrom: -1 },
      name: 'department_1_role_1_effectiveFrom_-1',
    },
    { key: { employee: 1, effectiveTo: 1 }, name: 'employee_1_effectiveTo_1' },
  ]);
  await db.collection('import_runs').createIndexes([
    { key: { createdAt: -1 }, name: 'createdAt_-1' },
    { key: { checksum: 1, status: 1 }, name: 'checksum_1_status_1' },
  ]);
  await db.collection('audit_events').createIndexes([
    { key: { entity: 1, entityId: 1, at: -1 }, name: 'entity_1_entityId_1_at_-1' },
    { key: { at: -1 }, name: 'at_-1' },
  ]);
}
