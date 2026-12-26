// The employee's own recordings, kept so the department can hear what was said (user decision,
// December 2026: staff asked to play the voice on the ticket). Each successful transcription's
// audio is stored in the GridFS bucket `recordings`, named by its TranscriptionLog id. A ticket
// that uses the transcription links it (`metadata.ticket`); recordings never used in a ticket
// are deleted after RECORDING_UNUSED_HOURS by the worker's retention job. Audio is never logged.
import mongoose from 'mongoose';

export const RECORDINGS_BUCKET = 'recordings';
// A transcription can be used in a ticket for 24 hours (usableTranscriptions); one more hour
// covers a slow submit.
export const RECORDING_UNUSED_HOURS = 25;

const bucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: RECORDINGS_BUCKET });
const files = () => mongoose.connection.db.collection(`${RECORDINGS_BUCKET}.files`);
const asId = (value) => new mongoose.Types.ObjectId(String(value));

/** Stores one recording's audio for its transcription. */
export async function saveRecording({
  transcriptionId,
  employeeId,
  buffer,
  mediaType,
  seconds,
  words,
}) {
  await new Promise((resolve, reject) => {
    const upload = bucket().openUploadStream(String(transcriptionId), {
      metadata: {
        transcription: asId(transcriptionId),
        employee: asId(employeeId),
        mediaType,
        seconds,
        // Sarvam's word timings ([{ text, start, end }], seconds), for highlighting while it plays.
        ...(words?.length && { words }),
      },
    });
    upload.once('finish', resolve);
    upload.once('error', reject);
    upload.end(buffer);
  });
}

/** Marks the recordings of these transcriptions as part of a ticket, so they are kept. */
export async function linkRecordings(ticketId, transcriptionIds) {
  if (!transcriptionIds?.length) return;
  await files().updateMany(
    { 'metadata.transcription': { $in: transcriptionIds.map(asId) } },
    { $set: { 'metadata.ticket': asId(ticketId) } },
  );
}

/**
 * The ticket's recordings in the order spoken: `[{ id, seconds, words }]` (id = transcription
 * id; words = Sarvam's timings, or null when there are none).
 */
export async function ticketRecordings(ticket) {
  const ids = (ticket.voice?.transcriptions ?? []).map(String);
  if (!ids.length) return [];
  const found = await files()
    .find(
      { 'metadata.transcription': { $in: ids.map(asId) } },
      { projection: { metadata: 1, length: 1 } },
    )
    .toArray();
  const byId = new Map(found.map((f) => [String(f.metadata.transcription), f]));
  return ids
    .filter((id) => byId.has(id))
    .map((id) => {
      const { seconds, words } = byId.get(id).metadata;
      return { id, seconds: seconds ?? null, words: words ?? null };
    });
}

/** One of the ticket's recordings to stream, or null when it is not the ticket's or is gone. */
export async function openRecording(ticket, transcriptionId) {
  const ids = (ticket.voice?.transcriptions ?? []).map(String);
  if (!mongoose.isValidObjectId(transcriptionId) || !ids.includes(String(transcriptionId)))
    return null;
  const file = await files().findOne({ 'metadata.transcription': asId(transcriptionId) });
  if (!file) return null;
  return {
    length: file.length,
    mediaType: file.metadata?.mediaType || 'application/octet-stream',
    stream: () => bucket().openDownloadStream(file._id),
  };
}

/** Deletes the recordings matching `filter` (on the files collection); returns how many. */
async function deleteWhere(filter) {
  const found = await files()
    .find(filter, { projection: { _id: 1 } })
    .toArray();
  for (const file of found)
    await bucket()
      .delete(file._id)
      .catch((error) => {
        if (!/not found/i.test(error.message)) throw error;
      });
  return found.length;
}

/** Removes a ticket's recordings (redaction). */
export const deleteTicketRecordings = (ticket) =>
  deleteWhere({
    'metadata.transcription': {
      $in: (ticket.voice?.transcriptions ?? []).map((id) => asId(id)),
    },
  });

/** Removes recordings no ticket used, once they can no longer be used. */
export const deleteUnusedRecordings = (now = new Date()) =>
  deleteWhere({
    'metadata.ticket': { $exists: false },
    uploadDate: { $lt: new Date(now.getTime() - RECORDING_UNUSED_HOURS * 60 * 60 * 1000) },
  });
