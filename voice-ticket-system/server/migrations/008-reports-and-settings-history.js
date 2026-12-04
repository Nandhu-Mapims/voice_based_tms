// Phase 8: setting versions, and indexes for the closed-ticket report and the audit report.
// Safe to re-run.
export const description = 'Setting versions, report and audit-report indexes';

const VERSIONED = [
  'routing.settings',
  'sla.policy',
  'notifications.settings',
  'speech.keyterms',
  'retention.settings',
];

export async function up(db) {
  await db
    .collection('setting_versions')
    .createIndex({ setting: 1, version: -1 }, { name: 'setting_1_version_-1', unique: true });
  await db
    .collection('tickets')
    .createIndex(
      { closedAt: 1 },
      { name: 'closedAt_1', partialFilterExpression: { closedAt: { $type: 'date' } } },
    );
  await db
    .collection('audit_events')
    .createIndex({ action: 1, at: -1 }, { name: 'action_1_at_-1' });

  // The values in use when versioning started become version 1 of each setting.
  const settings = await db
    .collection('settings')
    .find({ _id: { $in: VERSIONED } })
    .toArray();
  for (const setting of settings) {
    await db.collection('setting_versions').updateOne(
      { setting: setting._id, version: 1 },
      {
        $setOnInsert: {
          value: setting.value,
          editor: setting.updatedBy ?? null,
          reason: 'Value in use when settings history started',
          at: setting.updatedAt ?? new Date(),
        },
      },
      { upsert: true },
    );
  }
}
