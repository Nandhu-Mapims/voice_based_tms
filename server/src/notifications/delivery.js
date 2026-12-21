// WhatsApp delivery: the worker sends waiting messages through WATI with retries, reconciles
// requests whose outcome is unknown, and applies WATI's delivery reports. Ticket work never waits
// for any of this; a WATI outage only delays WhatsApp messages (in-app alerts are unaffected).
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Notification, WebhookEvent } from '../models.js';
import { notificationSettings, whatsappConfigured } from './settings.js';
import { sendTemplate, webhookStatus } from './wati.js';

const MINUTE = 60 * 1000;
// Waits after the 1st, 2nd, 3rd... failed attempt.
const BACKOFF_MINUTES = [1, 5, 15, 60];
// A claimed message whose sender stopped is treated as possibly sent after this long.
const STALE_CLAIM_MS = 5 * MINUTE;
// An unknown outcome is resent if WATI has not reported on it by then.
const RECONCILE_AFTER_MS = 15 * MINUTE;
const AUTH_PAUSE_MS = 10 * MINUTE;
const BATCH = 20;

// Later delivery states win; an older report arriving late changes nothing.
const RANK = {
  PENDING: 0,
  SENDING: 0,
  UNCERTAIN: 1,
  ACCEPTED: 2,
  SENT: 3,
  FAILED: 4, // a delivery report proves it arrived after all
  DELIVERED: 5,
  READ: 6,
};
const below = (status) => Object.keys(RANK).filter((s) => RANK[s] < RANK[status]);

const backoff = (attempts) =>
  BACKOFF_MINUTES[Math.min(attempts - 1, BACKOFF_MINUTES.length - 1)] * MINUTE;

const dayStamp = (date) => date.toISOString().slice(0, 10).replaceAll('-', '');

/** In-memory pause after WATI refuses the token (single worker instance). */
const pause = { until: 0 };
export const whatsappPausedUntil = () => (pause.until > Date.now() ? new Date(pause.until) : null);

/** Sends due WhatsApp messages. Returns counts by outcome. */
export async function sendPending({ config, logger, now = new Date(), fetchImpl } = {}) {
  const counts = { ACCEPTED: 0, RETRY: 0, UNCERTAIN: 0, FAILED: 0, SKIPPED: 0 };
  if (pause.until > now.getTime()) return counts;
  const settings = await notificationSettings();
  const enabled = settings.whatsappEnabled && whatsappConfigured(config);

  for (let i = 0; i < BATCH; i += 1) {
    // Claim one message at a time, so two workers never send the same one.
    const message = await Notification.findOneAndUpdate(
      { channel: 'WHATSAPP', status: 'PENDING', nextAttemptAt: { $lte: now } },
      { $set: { status: 'SENDING', claimedAt: now } },
      { sort: { nextAttemptAt: 1 }, new: true },
    );
    if (!message) break;

    if (!enabled) {
      await Notification.updateOne(
        { _id: message._id },
        { $set: { status: 'SKIPPED', error: 'WHATSAPP_OFF' } },
      );
      counts.SKIPPED += 1;
      continue;
    }

    const attempts = message.attempts + 1;
    const result = await sendTemplate(
      config.wati,
      {
        template: message.template,
        broadcastName: `helpdesk-${message.kind.toLowerCase()}-${dayStamp(now)}`,
        to: message.to,
        localMessageId: String(message._id),
        params: {
          ticket_number: message.ticketNumber,
          department: message.department || 'Helpdesk',
          link: config.publicAppUrl ? `${config.publicAppUrl}/#/ticket/${message.ticket}` : '',
        },
      },
      { fetchImpl },
    );
    const update = { attempts, lastAttemptAt: now, error: result.error ?? null };
    if (result.outcome === 'ACCEPTED') {
      Object.assign(update, {
        status: 'ACCEPTED',
        acceptedAt: now,
        'provider.broadcastId': result.broadcastId,
      });
    } else if (result.outcome === 'RETRY' && attempts < config.wati.maxAttempts) {
      Object.assign(update, {
        status: 'PENDING',
        nextAttemptAt: new Date(
          now.getTime() + Math.max(backoff(attempts), result.retryAfterMs ?? 0),
        ),
      });
    } else if (result.outcome === 'UNCERTAIN') {
      update.status = 'UNCERTAIN';
    } else {
      Object.assign(update, { status: 'FAILED', failedAt: now });
    }
    // Only if nothing (e.g. an early delivery report) moved it meanwhile.
    await Notification.updateOne({ _id: message._id, status: 'SENDING' }, { $set: update });
    counts[result.outcome] += 1;

    if (result.auth) {
      pause.until = now.getTime() + AUTH_PAUSE_MS;
      logger?.error(
        { alert: 'wati', status: 'auth' },
        'WATI refused the API token; WhatsApp sending paused for 10 minutes',
      );
      break;
    }
    if (result.outcome !== 'ACCEPTED')
      logger?.warn(
        { alert: 'wati', outcome: result.outcome, error: result.error },
        'WhatsApp send',
      );
  }
  return counts;
}

/**
 * Requests whose outcome is unknown: if WATI has reported nothing after a while, the message is
 * sent again (a rare duplicate is better than a missed alert); out of attempts, it fails.
 */
export async function reconcileWhatsapp({ config, now = new Date() }) {
  const stale = await Notification.updateMany(
    { channel: 'WHATSAPP', status: 'SENDING', claimedAt: { $lt: new Date(now - STALE_CLAIM_MS) } },
    { $set: { status: 'UNCERTAIN', error: 'The sender stopped while sending' } },
  );
  const due = {
    channel: 'WHATSAPP',
    status: 'UNCERTAIN',
    lastAttemptAt: { $lt: new Date(now - RECONCILE_AFTER_MS) },
  };
  const retried = await Notification.updateMany(
    { ...due, attempts: { $lt: config.wati.maxAttempts } },
    {
      $set: { status: 'PENDING', nextAttemptAt: now, error: 'No report from WATI; sending again' },
    },
  );
  const failed = await Notification.updateMany(
    { ...due, attempts: { $gte: config.wati.maxAttempts } },
    { $set: { status: 'FAILED', failedAt: now, error: 'No confirmation from WATI' } },
  );
  return {
    stale: stale.modifiedCount,
    retried: retried.modifiedCount,
    failed: failed.modifiedCount,
  };
}

/** Identifies one delivery report, so a repeated webhook is recognised. */
function reportKey(event) {
  const fields = [
    event.eventType,
    event.id,
    event.whatsappMessageId,
    event.localMessageId,
    event.statusString,
    event.timestamp ?? event.created,
  ].map((v) => String(v ?? ''));
  return crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/**
 * Applies one WATI status webhook. Repeats are ignored, reports for unknown messages are only
 * counted, and an out-of-order report never moves a message back.
 * @returns {'applied'|'duplicate'|'unmatched'|'ignored'}
 */
export async function applyDeliveryReport(event, now = new Date()) {
  if (!event || typeof event !== 'object') return 'ignored';
  const status = webhookStatus(event);
  const key = reportKey(event);
  try {
    await WebhookEvent.create({
      _id: key,
      provider: 'WATI',
      eventType: String(event.eventType ?? ''),
    });
  } catch (error) {
    if (error.code === 11000) return 'duplicate';
    throw error;
  }
  if (!status) return 'ignored';

  const local = String(event.localMessageId ?? '');
  const waId = event.whatsappMessageId ? String(event.whatsappMessageId) : null;
  const message = mongoose.isValidObjectId(local)
    ? await Notification.findOne({ _id: local, channel: 'WHATSAPP' }).select('_id').lean()
    : waId
      ? await Notification.findOne({ 'provider.whatsappMessageId': waId }).select('_id').lean()
      : null;
  if (!message) {
    await WebhookEvent.updateOne({ _id: key }, { $set: { matched: false } });
    return 'unmatched';
  }

  const set = {
    status,
    'provider.status': String(event.statusString ?? status).slice(0, 40),
    'provider.statusAt': now,
  };
  if (status === 'DELIVERED' || status === 'READ') set.deliveredAt = now;
  if (status === 'FAILED')
    Object.assign(set, {
      failedAt: now,
      'provider.failedCode': String(event.failedCode ?? '').slice(0, 40),
      'provider.failedDetail': String(event.failedDetail ?? '').slice(0, 300),
      error: `WhatsApp: ${String(event.failedDetail ?? 'not delivered').slice(0, 300)}`,
    });
  await Notification.updateOne({ _id: message._id, status: { $in: below(status) } }, { $set: set });
  if (waId)
    await Notification.updateOne(
      { _id: message._id, 'provider.whatsappMessageId': { $exists: false } },
      { $set: { 'provider.whatsappMessageId': waId } },
    );
  await WebhookEvent.updateOne(
    { _id: key },
    { $set: { matched: true, notification: message._id } },
  );
  return 'applied';
}
