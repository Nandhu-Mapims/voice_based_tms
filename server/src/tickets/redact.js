// Removes text or files that must not be stored from one ticket (see src/redact-ticket.js).
import mongoose from 'mongoose';
import { recordAudit } from '../audit.js';
import { Ticket } from '../models.js';
import { deleteTicketRecordings } from '../speech/recordings.js';

export const REMOVED_TEXT =
  '[Removed by the helpdesk administrator: this text contained details that must not be stored here.]';

/**
 * @param {{ number: string, reason: string, description?: boolean, messages?: string[], attachments?: string[] }} request
 *   attachments: file ids, or ['all'].
 * @returns {Promise<string[]>} what was removed
 */
export async function redactTicket({
  number,
  reason,
  description,
  messages = [],
  attachments = [],
}) {
  if (!number || !reason || reason.length < 3)
    throw new Error('A ticket number and a reason are required');
  const ticket = await Ticket.findOne({ number });
  if (!ticket) throw new Error(`No ticket ${number}`);

  const removed = [];
  if (description) {
    ticket.description = REMOVED_TEXT;
    ticket.summary = undefined;
    ticket.translation = undefined;
    removed.push('description');
  }
  for (const id of messages) {
    const message = ticket.messages.id(id);
    if (!message) throw new Error(`Ticket ${number} has no message ${id}`);
    message.body = REMOVED_TEXT;
    removed.push(`message ${id}`);
  }
  const files = attachments.includes('all')
    ? [...ticket.attachments]
    : attachments.map((id) => {
        const file = ticket.attachments.find((a) => String(a.fileId) === id);
        if (!file) throw new Error(`Ticket ${number} has no attachment ${id}`);
        return file;
      });
  if (!removed.length && !files.length) throw new Error('Nothing chosen to remove');

  const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'attachments',
  });
  for (const file of files) {
    await bucket.delete(file.fileId).catch((error) => {
      if (!/not found/i.test(error.message)) throw error;
    });
    removed.push(`file ${file.fileId}`);
  }
  const gone = new Set(files.map((file) => String(file.fileId)));
  ticket.attachments = ticket.attachments.filter((a) => !gone.has(String(a.fileId)));
  // The recordings hold the same words as the description: they go with it.
  if (description) {
    const recordings = await deleteTicketRecordings(ticket);
    if (recordings) removed.push(`${recordings} recording(s)`);
  }
  ticket.privacyFlags = undefined;
  ticket.events.push({ action: 'REDACTED', note: reason, internal: true });
  await ticket.save();
  await recordAudit({
    action: 'TICKET_REDACTED',
    entity: 'Ticket',
    entityId: ticket._id,
    reason,
    changes: { removed: { from: null, to: removed.join(', ') } },
  });
  return removed;
}
