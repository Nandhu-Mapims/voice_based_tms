// Phase 6: the HoD work queue (delegation, transfers, SLA sweep) and restricted categories.
// Safe to re-run.
export const description = 'Work queue indexes and restricted categories';

export async function up(db) {
  await db.collection('tickets').createIndexes([
    { key: { assignee: 1, status: 1 }, name: 'assignee_1_status_1' },
    {
      key: { 'transfer.toDepartment': 1 },
      name: 'transfer.toDepartment_1',
      partialFilterExpression: { 'transfer.status': 'PENDING' },
    },
    { key: { status: 1, 'sla.resolutionDueAt': 1 }, name: 'status_1_sla.resolutionDueAt_1' },
  ]);

  // Existing categories are not restricted; an admin marks HR/payroll-type categories.
  await db
    .collection('categories')
    .updateMany({ restricted: { $exists: false } }, { $set: { restricted: false } });
}
