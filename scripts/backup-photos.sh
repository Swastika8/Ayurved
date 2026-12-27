#!/usr/bin/env bash
# Archive public clinic photos, including archived objects needed for restores.
set -euo pipefail
umask 077
: "${CF_ACCOUNT_ID:?}" "${R2_PHOTO_BUCKET:?}" "${R2_BACKUP_BUCKET:?}" "${BACKUP_PASSPHRASE:?}"
if [[ "$R2_PHOTO_BUCKET" == "$R2_BACKUP_BUCKET" ]]; then
  echo "Use a separate private backup bucket." >&2
  exit 1
fi
endpoint="https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/photos"
aws s3 sync "s3://$R2_PHOTO_BUCKET/photos/" "$work/photos/" --endpoint-url "$endpoint" --only-show-errors
archive="photos-$(date -u +%Y%m%dT%H%M%SZ).tar.gpg"
tar -C "$work" -cf - photos |
  gpg --batch --yes --quiet --pinentry-mode loopback --symmetric --cipher-algo AES256 \
    --passphrase-fd 3 --output "$work/$archive" 3<<<"$BACKUP_PASSPHRASE"
aws s3 cp "$work/$archive" "s3://$R2_BACKUP_BUCKET/backups/$archive" --endpoint-url "$endpoint"
