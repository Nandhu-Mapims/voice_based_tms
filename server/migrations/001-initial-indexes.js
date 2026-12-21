// Unique business keys and the ticket list/queue indexes. createIndexes is idempotent.
// Index names match Mongoose's defaults so development auto-indexing does not conflict.
export const description = 'Unique master keys and ticket query indexes';

export async function up(db) {
  await db.collection('employees').createIndexes([
    { key: { employeeId: 1 }, name: 'employeeId_1', unique: true },
    { key: { department: 1 }, name: 'department_1' },
  ]);
  await db.collection('departments').createIndexes([
    { key: { code: 1 }, name: 'code_1', unique: true },
    { key: { name: 1 }, name: 'name_1', unique: true },
  ]);
  await db.collection('categories').createIndexes([
    { key: { code: 1 }, name: 'code_1', unique: true },
    { key: { name: 1 }, name: 'name_1', unique: true },
    { key: { department: 1 }, name: 'department_1' },
  ]);
  await db.collection('tickets').createIndexes([
    { key: { number: 1 }, name: 'number_1', unique: true },
    { key: { requester: 1, createdAt: -1 }, name: 'requester_1_createdAt_-1' },
    { key: { hod: 1, status: 1, createdAt: -1 }, name: 'hod_1_status_1_createdAt_-1' },
    {
      key: { department: 1, status: 1, createdAt: -1 },
      name: 'department_1_status_1_createdAt_-1',
    },
    { key: { status: 1, createdAt: -1 }, name: 'status_1_createdAt_-1' },
  ]);
}
