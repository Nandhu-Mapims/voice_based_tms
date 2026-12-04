// Phase 7: notification outbox, alerts and WhatsApp delivery tracking. Safe to re-run.
export const description = 'Notifications, webhook deduplication and the ticket outbox';

export async function up(db) {
  await db.collection('notifications').createIndexes([
    { key: { dedupeKey: 1 }, name: 'dedupeKey_1', unique: true },
    {
      key: { recipient: 1, channel: 1, createdAt: -1 },
      name: 'recipient_1_channel_1_createdAt_-1',
    },
    {
      key: { channel: 1, status: 1, nextAttemptAt: 1 },
      name: 'channel_1_status_1_nextAttemptAt_1',
    },
    { key: { createdAt: -1 }, name: 'createdAt_-1' },
    {
      key: { 'provider.whatsappMessageId': 1 },
      name: 'provider.whatsappMessageId_1',
      partialFilterExpression: { 'provider.whatsappMessageId': { $type: 'string' } },
    },
  ]);
  await db
    .collection('webhook_events')
    .createIndex(
      { receivedAt: 1 },
      { name: 'receivedAt_1', expireAfterSeconds: 30 * 24 * 60 * 60 },
    );
  await db.collection('tickets').createIndexes([
    {
      key: { 'events.outbox': 1 },
      name: 'events.outbox_1',
      partialFilterExpression: { 'events.outbox': 'PENDING' },
    },
    {
      key: { 'messages.outbox': 1 },
      name: 'messages.outbox_1',
      partialFilterExpression: { 'messages.outbox': 'PENDING' },
    },
  ]);
  // Existing employees receive WhatsApp alerts unless they opt out.
  await db
    .collection('employees')
    .updateMany({ whatsappOptOut: { $exists: false } }, { $set: { whatsappOptOut: false } });
}
