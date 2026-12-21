// Linked tickets: one report sent to several departments creates a ticket for each, sharing
// `group`. Safe to re-run.
export const description = 'Index for linked tickets';

export async function up(db) {
  await db
    .collection('tickets')
    .createIndex(
      { group: 1 },
      { name: 'group_1', partialFilterExpression: { group: { $type: 'objectId' } } },
    );
}
