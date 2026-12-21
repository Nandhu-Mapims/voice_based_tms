// Phase 3: account activation codes, duplicate-submit protection for tickets, and the
// attachment file store. Every step is safe to re-run.
export const description = 'Access codes, ticket client request ids and attachment storage';

export async function up(db) {
  await db.collection('access_codes').createIndexes([
    { key: { employee: 1 }, name: 'employee_1', unique: true },
    // Expired codes are removed by MongoDB; used and burnt codes are deleted by the API.
    { key: { expiresAt: 1 }, name: 'expiresAt_1', expireAfterSeconds: 0 },
  ]);

  await db.collection('tickets').createIndex(
    { requester: 1, clientRequestId: 1 },
    {
      name: 'requester_1_clientRequestId_1',
      unique: true,
      partialFilterExpression: { clientRequestId: { $type: 'string' } },
    },
  );

  // The indexes the MongoDB driver's GridFSBucket expects for the "attachments" bucket.
  await db
    .collection('attachments.files')
    .createIndex({ filename: 1, uploadDate: 1 }, { name: 'filename_1_uploadDate_1' });
  await db
    .collection('attachments.chunks')
    .createIndex({ files_id: 1, n: 1 }, { name: 'files_id_1_n_1', unique: true });
}
