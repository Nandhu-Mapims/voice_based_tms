#!/usr/bin/env bash
# Proves a backup restores: decrypts it into a throwaway MongoDB container with no network at
# all (isolated from the live stack and the internet), compares documents per collection with
# the counts taken at backup time, checks indexes and the migration record, then deletes the
# container. Prints a report to keep as evidence (docs/operations.md, "Restore test").
#
#   deploy/scripts/restore-test.sh backups/vts-<time>.archive.gz.gpg
#   BACKUP_PASSPHRASE_FILE  the passphrase file used for the backup (required)
#   MONGO_IMAGE             default mongo:8.0 (match the live version)
set -euo pipefail
umask 077

archive=${1:?Usage: restore-test.sh <backup .archive.gz.gpg>}
: "${BACKUP_PASSPHRASE_FILE:?Set BACKUP_PASSPHRASE_FILE}"
stem=${archive%.archive.gz.gpg}
counts="$stem.counts.json"
[ -r "$counts" ] || { echo "Missing $counts (written by backup.sh)" >&2; exit 1; }
image=${MONGO_IMAGE:-mongo:8.0}
name="vts-restore-test-$$"

echo "Restore test of $(basename "$archive") on $(date -u +%FT%TZ)"
if [ -r "$stem.sha256" ]; then
  (cd "$(dirname "$archive")" && sha256sum -c --quiet "$(basename "$stem").sha256") && echo "checksum: ok"
fi

docker run -d --rm --name "$name" --network none "$image" > /dev/null
trap 'docker rm -f "$name" > /dev/null 2>&1 || true' EXIT
for _ in $(seq 1 60); do
  docker exec "$name" mongosh --quiet --norc --eval 'db.adminCommand({ ping: 1 }).ok' 2> /dev/null | grep -q 1 && break
  sleep 1
done

start=$(date +%s)
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" \
  --decrypt "$archive" | docker exec -i "$name" mongorestore --quiet --archive --gzip
echo "restore: ok in $(( $(date +%s) - start )) s into $image (network: none)"

docker exec -i "$name" mongosh --quiet --norc --eval "
  const expected = $(cat "$counts");
  const target = db.getSiblingDB(expected.db);
  let failures = 0;
  print('database: ' + expected.db + ', backup taken ' + expected.at);
  for (const [name, count] of Object.entries(expected.counts)) {
    const restored = target[name].countDocuments();
    const indexes = target[name].getIndexes().length;
    const ok = restored === count;
    if (!ok) failures++;
    print((ok ? 'ok   ' : 'DIFF ') + name.padEnd(28) + ' expected ' + String(count).padStart(7) + ', restored ' + String(restored).padStart(7) + ', indexes ' + indexes);
  }
  const last = target.schema_migrations.find().sort({ _id: -1 }).limit(1).toArray()[0];
  print('latest migration: ' + (last ? last._id : 'none'));
  if (!last) failures++;
  print(failures ? 'RESULT: FAILED (' + failures + ' problem(s))' : 'RESULT: PASSED');
  quit(failures ? 1 : 0);"
