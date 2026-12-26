// How long operational records are kept. The worker deletes older ones every hour. Tickets,
// attachments, the recordings used in tickets and the audit log are kept: their retention is a
// Phase 9 privacy decision. Recordings no ticket used are deleted after a day.
import { HttpError } from '../http.js';
import { Notification, Setting, TranscriptionLog } from '../models.js';
import { deleteUnusedRecordings } from '../speech/recordings.js';
import { saveSetting } from './store.js';

export const RETENTION_ID = 'retention.settings';
const DAY = 24 * 60 * 60 * 1000;
export const RETENTION_LIMITS = Object.freeze({
  // Transcription metadata (never audio or text): voice usage and cost reports read it.
  transcriptionLogDays: { min: 90, max: 3650, fallback: 365 },
  // In-app alerts and WhatsApp delivery records.
  notificationDays: { min: 30, max: 3650, fallback: 180 },
});
export const DEFAULT_RETENTION = Object.freeze(
  Object.fromEntries(Object.entries(RETENTION_LIMITS).map(([key, l]) => [key, l.fallback])),
);

export async function retentionSettings() {
  const stored = await Setting.findById(RETENTION_ID).lean();
  return { ...DEFAULT_RETENTION, ...(stored?.value ?? {}) };
}

export function cleanRetention(input) {
  if (!input || typeof input !== 'object')
    throw new HttpError(400, 'Retention values are required');
  const clean = {};
  for (const [key, { min, max }] of Object.entries(RETENTION_LIMITS)) {
    const value = input[key];
    if (!Number.isInteger(value) || value < min || value > max)
      throw new HttpError(400, `${key} must be a whole number of days from ${min} to ${max}`);
    clean[key] = value;
  }
  return clean;
}

export const saveRetention = (value, actor, reason) =>
  saveSetting(RETENTION_ID, value, { actor, reason });

/** Deletes records older than the retention periods. Returns how many of each went. */
export async function applyRetention(now = new Date()) {
  const settings = await retentionSettings();
  const before = (days) => new Date(now.getTime() - days * DAY);
  const [logs, notifications, recordings] = await Promise.all([
    TranscriptionLog.deleteMany({ at: { $lt: before(settings.transcriptionLogDays) } }),
    Notification.deleteMany({ createdAt: { $lt: before(settings.notificationDays) } }),
    deleteUnusedRecordings(now),
  ]);
  return {
    transcriptionLogs: logs.deletedCount,
    notifications: notifications.deletedCount,
    unusedRecordings: recordings,
  };
}
