#!/usr/bin/env bash
# Encrypted backup of the application database: tickets, attachments (GridFS), audit, settings.
# Run from the repository folder on the host (e.g. /opt/voice-ticket-system); cron example in docs/operations.md ("Backup").
#
#   BACKUP_PASSPHRASE_FILE  file holding the passphrase (required; owner-only, chmod 400). Keep a
#                           copy in the hospital's password vault: without it no backup restores.
#   BACKUP_DIR              where the files go (default: backups). Copy them off the server too.
#   BACKUP_KEEP_DAYS        local files older than this are deleted (default: 14)
#   COMPOSE_FILE            compose file of the running stack (default: the one in .env, else
#                           compose.staging.yaml)
#
# Writes vts-<UTC time>.archive.gz.gpg (mongodump archive, gzip, then GnuPG AES-256 with an
# integrity check), .counts.json (documents per collection at backup time, for the restore test)
# and .sha256. The dump runs inside the MongoDB container with the credentials it already holds.
set -euo pipefail
umask 077

: "${BACKUP_PASSPHRASE_FILE:?Set BACKUP_PASSPHRASE_FILE}"
[ -r "$BACKUP_PASSPHRASE_FILE" ] || { echo "Cannot read $BACKUP_PASSPHRASE_FILE" >&2; exit 1; }
BACKUP_DIR=${BACKUP_DIR:-backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
# Compose reads COMPOSE_FILE from .env itself (production sets it there); staging is the fallback.
if [ -z "${COMPOSE_FILE:-}" ] && ! grep -qs '^COMPOSE_FILE=' .env; then
  export COMPOSE_FILE=compose.staging.yaml
fi

mkdir -p "$BACKUP_DIR"
base="$BACKUP_DIR/vts-$(date -u +%Y%m%dT%H%M%SZ)"

# The password goes to the tools through a temporary file inside the container, not arguments.
with_auth='f=$(mktemp); trap "rm -f \"$f\"" EXIT; printf "password: %s\n" "$MONGO_INITDB_ROOT_PASSWORD" > "$f";'

docker compose exec -T mongo sh -c "$with_auth"'
  mongodump --config "$f" --username "$MONGO_INITDB_ROOT_USERNAME" --authenticationDatabase admin \
    --db "$MONGO_APP_DB" --quiet --archive --gzip' |
  gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" \
    --symmetric --cipher-algo AES256 --output "$base.archive.gz.gpg.part"

docker compose exec -T mongo sh -c 'mongosh --quiet --norc \
  -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin \
  "$MONGO_APP_DB" --eval "
    const counts = {};
    for (const name of db.getCollectionNames().sort()) counts[name] = db[name].countDocuments();
    print(JSON.stringify({ db: db.getName(), at: new Date(), counts }));"' > "$base.counts.json"

mv "$base.archive.gz.gpg.part" "$base.archive.gz.gpg"
(cd "$BACKUP_DIR" && sha256sum "$(basename "$base").archive.gz.gpg" > "$(basename "$base").sha256")

find "$BACKUP_DIR" -maxdepth 1 -name 'vts-*' -type f -mtime "+$KEEP_DAYS" -delete
size=$(wc -c < "$base.archive.gz.gpg")
echo "$(date -u +%FT%TZ) backup ok: $base.archive.gz.gpg ($size bytes)"
