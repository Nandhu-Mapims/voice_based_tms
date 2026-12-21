// Tickets belong to departments, not to HoDs: every member of a department's staff sees its
// tickets and any of them picks one up. This moves existing data to that model:
// - a ticket being worked on with nobody picked up is given to the HoD who held it, so their work
//   continues; every other open ticket waits in its department's queue
// - tickets, departments and employees lose their HoD fields and the HOD role
// - the HoD index goes; hod_assignments stays as history
// Safe to re-run: each step only touches documents that still have the old fields.
export const description = 'Department queues instead of HoD ownership';

export async function up(db) {
  const tickets = db.collection('tickets');
  await tickets.updateMany(
    {
      status: { $in: ['IN_PROGRESS', 'INFO_REQUESTED', 'RESOLVED'] },
      hod: { $type: 'objectId' },
      assignee: { $not: { $type: 'objectId' } },
    },
    [{ $set: { assignee: '$hod' } }],
  );
  await tickets.updateMany({ hod: { $exists: true } }, { $unset: { hod: '' } });
  await db
    .collection('departments')
    .updateMany(
      { $or: [{ hod: { $exists: true } }, { backupHod: { $exists: true } }] },
      { $unset: { hod: '', backupHod: '' } },
    );
  await db.collection('employees').updateMany({ role: 'HOD' }, { $set: { role: 'EMPLOYEE' } });
  const indexes = await tickets.indexes();
  if (indexes.some((index) => index.name === 'hod_1_status_1_createdAt_-1'))
    await tickets.dropIndex('hod_1_status_1_createdAt_-1');
}
