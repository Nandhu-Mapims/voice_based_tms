// One-time activation and reset codes are replaced by the default first password
// (DEFAULT_PASSWORD): accounts without a password of their own sign in with it and must choose
// one. The codes collection (with its indexes) is no longer used, so it goes. Safe to re-run.
export const description = 'Default first password instead of activation codes';

export async function up(db) {
  const exists = await db.listCollections({ name: 'access_codes' }, { nameOnly: true }).hasNext();
  if (exists) await db.collection('access_codes').drop();
}
