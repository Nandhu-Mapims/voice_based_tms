// Admin notification settings: whether WhatsApp is on, and the approved WATI template for each
// alert kind. A kind without a template is in-app only.
import mongoose from 'mongoose';
import { HttpError } from '../http.js';
import { Setting } from '../models.js';
import { NOTIFICATION_KINDS, RETIRED_KINDS } from './rules.js';
import { saveSetting } from '../settings/store.js';

const SETTINGS_ID = 'notifications.settings';
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;

export const DEFAULT_NOTIFICATION_SETTINGS = Object.freeze({
  whatsappEnabled: false,
  templates: {},
  // Who hears about level-2 escalations (missed resolution targets). Empty: every admin.
  escalationContacts: [],
});
const MAX_ESCALATION_CONTACTS = 10;

export async function notificationSettings() {
  const stored = await Setting.findById(SETTINGS_ID).lean();
  return { ...structuredClone(DEFAULT_NOTIFICATION_SETTINGS), ...(stored?.value ?? {}) };
}

export async function saveNotificationSettings(settings, actor, reason) {
  await saveSetting(SETTINGS_ID, settings, { actor, reason });
}

/** WATI is configured for this process (URL and token present). */
export const whatsappConfigured = (config) => Boolean(config.wati.apiUrl && config.wati.token);

export function cleanNotificationSettings(input, { configured }) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Settings are required');
  if (typeof input.whatsappEnabled !== 'boolean')
    throw new HttpError(400, 'whatsappEnabled must be true or false');
  const templates = {};
  for (const [kind, name] of Object.entries(input.templates ?? {})) {
    if (RETIRED_KINDS.has(kind)) continue; // a template saved for an alert that no longer exists
    if (!NOTIFICATION_KINDS.includes(kind)) throw new HttpError(400, `Unknown alert kind ${kind}`);
    const value = typeof name === 'string' ? name.trim() : '';
    if (!value) continue;
    // WhatsApp template names are lower case letters, digits and underscores.
    if (!TEMPLATE_NAME.test(value))
      throw new HttpError(400, `Template for ${kind}: use the approved name (a-z, 0-9, _)`);
    templates[kind] = value;
  }
  if (input.whatsappEnabled && !configured)
    throw new HttpError(400, 'WATI is not configured on the server (WATI_API_URL, WATI_API_TOKEN)');
  if (input.whatsappEnabled && !Object.keys(templates).length)
    throw new HttpError(400, 'Name at least one approved template before switching WhatsApp on');
  const contacts = input.escalationContacts ?? [];
  if (
    !Array.isArray(contacts) ||
    contacts.length > MAX_ESCALATION_CONTACTS ||
    !contacts.every((id) => mongoose.isValidObjectId(id))
  )
    throw new HttpError(400, `Escalation contacts: up to ${MAX_ESCALATION_CONTACTS} employees`);
  return {
    whatsappEnabled: input.whatsappEnabled,
    templates,
    escalationContacts: [...new Set(contacts.map(String))],
  };
}
