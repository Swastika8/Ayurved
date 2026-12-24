#!/usr/bin/env bash
# Restores a backup into an EMPTY database, all or nothing. Afterwards run neon/runtime-role.sql there.
# Usage: RESTORE_DATABASE_URL=<owner URL, not pooled> BACKUP_PASSPHRASE=<secret> scripts/restore.sh <file>
set -euo pipefail
: "${RESTORE_DATABASE_URL:?}" "${BACKUP_PASSPHRASE:?}" "${1:?backup file}"
gpg --batch --quiet --pinentry-mode loopback --decrypt --passphrase-fd 3 "$1" 3<<<"$BACKUP_PASSPHRASE" |
  "${PG_BIN:+$PG_BIN/}pg_restore" --no-owner --no-privileges --single-transaction --exit-on-error \
    --dbname="$RESTORE_DATABASE_URL"
echo restored
