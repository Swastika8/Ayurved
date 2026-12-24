#!/usr/bin/env bash
# Writes one encrypted database backup. Unencrypted data never touches the disk.
# Usage: BACKUP_DATABASE_URL=<owner URL, not pooled> BACKUP_PASSPHRASE=<secret> scripts/backup.sh [folder]
# Needs pg_dump 17 or newer (or PG_BIN=<its folder>) and gpg.
set -euo pipefail
umask 077
: "${BACKUP_DATABASE_URL:?}" "${BACKUP_PASSPHRASE:?}"
folder=${1:-backups}
mkdir -p "$folder"
file="$folder/swasthyam-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
trap 'rm -f "$file.partial"' EXIT
"${PG_BIN:+$PG_BIN/}pg_dump" --dbname="$BACKUP_DATABASE_URL" --format=custom --no-owner --no-privileges \
  --schema=clinic_private --schema=neon_auth |
  gpg --batch --yes --quiet --pinentry-mode loopback --symmetric --cipher-algo AES256 \
    --passphrase-fd 3 --output "$file.partial" 3<<<"$BACKUP_PASSPHRASE"
mv "$file.partial" "$file"
echo "$file"
