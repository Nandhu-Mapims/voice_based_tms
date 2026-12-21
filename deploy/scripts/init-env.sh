#!/usr/bin/env bash
# Writes .env for production from .env.production.example, with fresh random secrets. Run it once,
# from the repository folder on the server. It never overwrites an existing .env: the database keeps
# the passwords it was first started with.
set -euo pipefail
umask 077

[ -f .env.production.example ] || { echo "Run this from the repository folder" >&2; exit 1; }
[ ! -e .env ] || { echo ".env already exists; not changed" >&2; exit 1; }

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    MONGO_ROOT_PASSWORD= | MONGO_APP_PASSWORD= | WATI_WEBHOOK_TOKEN=) line="$line$(openssl rand -hex 24)" ;;
    JWT_SECRET=) line="$line$(openssl rand -hex 32)" ;;
  esac
  printf '%s\n' "$line"
done < .env.production.example > .env.part
mv .env.part .env
echo "Wrote .env (readable by you only). Now set APP_PUBLIC_URL, DEFAULT_PASSWORD and the vendor keys."
