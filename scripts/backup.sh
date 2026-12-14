#!/usr/bin/env bash
# Davylen backup: PostgreSQL dump + encrypted file storage, with retention.
# Usage: DATABASE_URL=... STORAGE_DIR=... BACKUP_DIR=/var/backups/davylen scripts/backup.sh
# Files in STORAGE_DIR are already encrypted with DATA_ENCRYPTION_KEY; keep that key in a
# separate safe place — without it the file backup cannot be restored.
# Copy BACKUP_DIR off-site (another provider/region) and test a restore regularly (docs/DEPLOY.md).
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${STORAGE_DIR:?STORAGE_DIR is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"
umask 077
pg_dump --format=custom --no-owner --dbname="$DATABASE_URL" --file="$BACKUP_DIR/db-$stamp.dump"
tar -C "$(dirname "$STORAGE_DIR")" -czf "$BACKUP_DIR/storage-$stamp.tar.gz" "$(basename "$STORAGE_DIR")"
( cd "$BACKUP_DIR" && sha256sum "db-$stamp.dump" "storage-$stamp.tar.gz" > "SHA256SUMS-$stamp" )
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'storage-*.tar.gz' -o -name 'SHA256SUMS-*' \) -mtime +"$KEEP_DAYS" -delete
echo "Backup written: $BACKUP_DIR/db-$stamp.dump, storage-$stamp.tar.gz"
