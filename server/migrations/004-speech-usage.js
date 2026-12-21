// Phase 4: the transcription usage log. Safe to re-run.
export const description = 'Transcription usage log indexes';

export async function up(db) {
  await db.collection('transcription_logs').createIndexes([
    { key: { at: -1 }, name: 'at_-1' },
    { key: { employee: 1, at: -1 }, name: 'employee_1_at_-1' },
  ]);
}
