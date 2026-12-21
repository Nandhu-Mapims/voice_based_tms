// What the intake form says when a report sounds like an emergency (catalogue P1): the numbers to
// call and a short instruction, set by an admin. A ticket never replaces the call; the form says
// so even before any number is set.
import { HttpError } from '../http.js';
import { Setting } from '../models.js';
import { saveSetting } from '../settings/store.js';

export const EMERGENCY_SETTINGS_ID = 'emergency.settings';
export const MAX_CONTACTS = 6;
const PHONE = /^\+?[0-9][0-9 -]{1,18}[0-9]$/;

export const DEFAULT_EMERGENCY_SETTINGS = Object.freeze({ message: '', contacts: [] });

export async function emergencySettings() {
  const stored = await Setting.findById(EMERGENCY_SETTINGS_ID).lean();
  return { ...structuredClone(DEFAULT_EMERGENCY_SETTINGS), ...(stored?.value ?? {}) };
}

/** Validates the admin's input; returns complete settings. */
export function cleanEmergencySettings(input) {
  if (input === null || typeof input !== 'object')
    throw new HttpError(400, 'Settings are required');
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  if (message.length > 300) throw new HttpError(400, 'The instruction is at most 300 characters');
  if (!Array.isArray(input.contacts)) throw new HttpError(400, 'contacts must be a list');
  if (input.contacts.length > MAX_CONTACTS)
    throw new HttpError(400, `At most ${MAX_CONTACTS} emergency numbers`);
  const contacts = input.contacts.map((contact) => {
    const label = typeof contact?.label === 'string' ? contact.label.trim() : '';
    const phone = typeof contact?.phone === 'string' ? contact.phone.trim() : '';
    if (!label || label.length > 40)
      throw new HttpError(400, 'Each number needs a name of at most 40 characters');
    if (!PHONE.test(phone))
      throw new HttpError(400, `"${label}": the number may hold digits, spaces, - and a leading +`);
    return { label, phone };
  });
  return { message, contacts };
}

export async function saveEmergencySettings(input, { actor, reason }) {
  if (!reason?.trim()) throw new HttpError(400, 'A reason is required');
  const value = cleanEmergencySettings(input);
  await saveSetting(EMERGENCY_SETTINGS_ID, value, { actor, reason });
  return value;
}
