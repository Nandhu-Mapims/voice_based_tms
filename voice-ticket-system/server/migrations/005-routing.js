// Phase 5: versioned routing rules, the routing test corpus, and category routing fields.
// Safe to re-run.
export const description = 'Routing rulesets, routing examples and category routing fields';

export async function up(db) {
  await db
    .collection('routing_rulesets')
    .createIndex({ version: 1 }, { name: 'version_1', unique: true });
  await db.collection('routing_examples').createIndexes([
    {
      key: { ticket: 1 },
      name: 'ticket_1',
      unique: true,
      partialFilterExpression: { ticket: { $type: 'objectId' } },
    },
    { key: { createdAt: -1 }, name: 'createdAt_-1' },
  ]);
  // Routing metrics read tickets by creation time.
  await db.collection('tickets').createIndex({ createdAt: -1 }, { name: 'createdAt_-1' });

  // Existing categories keep routing automatically, at normal priority.
  await db
    .collection('categories')
    .updateMany({ autoRoute: { $exists: false } }, { $set: { autoRoute: true } });
  await db
    .collection('categories')
    .updateMany({ priority: { $exists: false } }, { $set: { priority: 'NORMAL' } });
}
