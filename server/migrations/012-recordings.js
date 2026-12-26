// The employee's recordings are kept with the ticket (GridFS bucket "recordings", see
// src/speech/recordings.js): the driver's GridFS indexes, plus lookups by transcription and the
// clean-up of recordings no ticket used. Safe to re-run.
export const description = 'Recordings kept with tickets';

export async function up(db) {
  const files = db.collection('recordings.files');
  await files.createIndex({ filename: 1, uploadDate: 1 }, { name: 'filename_1_uploadDate_1' });
  await files.createIndex({ 'metadata.transcription': 1 }, { name: 'metadata.transcription_1' });
  await files.createIndex(
    { 'metadata.ticket': 1, uploadDate: 1 },
    { name: 'metadata.ticket_1_uploadDate_1' },
  );
  await db
    .collection('recordings.chunks')
    .createIndex({ files_id: 1, n: 1 }, { name: 'files_id_1_n_1', unique: true });
}
