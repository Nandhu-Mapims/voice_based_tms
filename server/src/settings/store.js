// Every admin setting is saved through here, so each saved value is kept as a numbered version
// with its editor and reason (the admin "Settings history" page). Reading stays with each module.
import { Setting, SettingVersion } from '../models.js';

/** Labels for the settings history page; also the list of settings that are versioned. */
export const VERSIONED_SETTINGS = {
  'routing.settings': 'Routing settings',
  'sla.policy': 'SLA policy',
  'notifications.settings': 'Notification settings',
  'speech.keyterms': 'Voice keyterms',
  'retention.settings': 'Retention',
  'emergency.settings': 'Emergency numbers',
};

export async function saveSetting(id, value, { actor, reason } = {}) {
  await Setting.updateOne({ _id: id }, { $set: { value, updatedBy: actor } }, { upsert: true });
  // Two saves at the same moment: the unique index makes the later one take the next number.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const last = await SettingVersion.findOne({ setting: id })
      .sort({ version: -1 })
      .select('version')
      .lean();
    try {
      await SettingVersion.create({
        setting: id,
        version: (last?.version ?? 0) + 1,
        value,
        editor: actor,
        reason: reason ? String(reason).slice(0, 500) : undefined,
      });
      return;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw new Error(`Could not number a new version of ${id}`);
}
